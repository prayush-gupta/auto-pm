const policyKeys=new Set([
  'firstActivityMs','reasoningIdleMs','outputIdleMs','attemptMs',
  'checkpointMs','checkpointTokens','repetitionWindowTokens',
]);
const budgets=require('./request-budgets.cjs');

function parseModelPolicies(raw){
  const value=JSON.parse(raw||'{}');
  const record=item=>item&&typeof item==='object'&&!Array.isArray(item);
  if(!record(value))throw Error('AUTO_PM_LLM_MODEL_POLICIES must contain a JSON object');
  for(const policy of Object.values(value)){
    if(record(policy)&&Object.hasOwn(policy,'silentReasoningMs'))throw Error('silentReasoningMs is unsupported; use firstActivityMs or reasoningIdleMs');
    if(!record(policy)||Object.entries(policy).some(([key,amount])=>key==='thinking'?
      typeof amount!=='boolean':!policyKeys.has(key)||!Number.isSafeInteger(amount)||
      amount<(key==='repetitionWindowTokens'?0:1)||
      amount>(key.endsWith('Tokens')?65536:budgets.model.maxAttemptMs)))
      throw Error('AUTO_PM_LLM_MODEL_POLICIES contains an invalid execution policy');
  }
  return value;
}

function executionPolicy(overrides={}){
  return {
    firstActivityMs:overrides.firstActivityMs??budgets.model.firstActivityMs,
    reasoningIdleMs:overrides.reasoningIdleMs??budgets.model.reasoningIdleMs,
    outputIdleMs:overrides.outputIdleMs??budgets.model.outputIdleMs,
    attemptMs:overrides.attemptMs??budgets.model.attemptMs,
    checkpointMs:overrides.checkpointMs??5000,
    checkpointTokens:overrides.checkpointTokens??512,
    repetitionWindowTokens:overrides.repetitionWindowTokens??64,
    thinking:overrides.thinking,
  };
}

function createRepetitionDetector(windowSize){
  if(!windowSize)return ()=>false;
  const words=[],recent=[];
  const maximum=Math.min(512,Math.max(windowSize,windowSize*4));
  const minimum=Math.max(3,Math.floor(Math.min(windowSize,64)/4));
  let observed=0;
  let tail='';
  let matching=0;
  return delta=>{
    // Structured output commonly has no whitespace between array elements.
    // Commas must finish tokens too, or a looping JSON evidence list remains
    // one unfinished token and can never reach the repetition detector.
    const parts=(tail+delta).split(/[\s,]+/);
    tail=parts.pop();
    for(const token of parts){
      if(!token)continue;
      matching=words.length===windowSize&&token===words[0]?matching+1:0;
      if(words.length===windowSize)words.shift();
      words.push(token);
      if(matching>=2*windowSize)return true;
      recent.push(token);if(recent.length>maximum*3)recent.shift();
      // A repeated paragraph need not have exactly the configured window size.
      // Require three identical consecutive cycles; differing list facts survive.
      if(++observed%8===0){
        const size=recent.length;
        for(let period=minimum;period<=Math.min(maximum,Math.floor(size/3));period++){
          let same=true;
          for(let i=0;i<period*2;i++)if(recent[size-1-i]!==recent[size-1-i-period]){same=false;break;}
          if(same)return true;
        }
      }

    }
    return false;
  };
}

async function readModelStream(response,kind,onActivity,signal,collectTools=false){
  const tools=[];
  const decoder=new TextDecoder();
  let pending='',content='',thinking='',final;
  const snapshot=()=>({content,thinking,final});
  async function consume(line){
    if(!line.trim())return;
    if(final)throw Error('Ollama returned data after the terminal frame');
    const part=JSON.parse(line);
    if(part.error){
      const repeated=part.error==='prediction aborted, token repeat limit reached';
      throw Object.assign(Error(repeated?'Ollama stopped generation after repeated output tokens':'Ollama reported a streaming error'),
        {code:repeated?'OLLAMA_TOKEN_REPEAT':'OLLAMA_STREAM_ERROR'});
    }
    const output=kind==='chat'?part.message?.content:part.response;
    const reasoning=kind==='chat'?part.message?.thinking:part.thinking;
    if(typeof output==='string'){content+=output;await require('./live-desk-model.cjs').observe(content,{model:part.model,reasoning_separate:!!reasoning});}
    if(typeof reasoning==='string')thinking+=reasoning;
    if(collectTools&&part.message?.tool_calls?.length)tools.push(...part.message.tool_calls);
    if(part.done===true)final=part;
    if(output||reasoning||final)onActivity(snapshot());
  }
  const iterator=response.body[Symbol.asyncIterator]();
  async function next(){
    signal.throwIfAborted();
    let abort;
    try{
      return await Promise.race([iterator.next(),new Promise((_,reject)=>{
        abort=()=>reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
      })]);
    }finally{signal.removeEventListener('abort',abort);}
  }
  let finished=false;
  try{for(;;){
    const {done,value:chunk}=await next();
    if(done){finished=true;break;}
    signal.throwIfAborted();
    pending+=decoder.decode(chunk,{stream:true});
    const lines=pending.split('\n');
    pending=lines.pop();
    for(const line of lines)await consume(line);
  }}finally{if(!finished)void Promise.resolve(iterator.return?.()).catch(()=>{});}
  signal.throwIfAborted();
  await consume(pending+decoder.decode());
  if(!final)throw Error('Ollama stream ended before the terminal frame');
  return kind==='chat'?{...final,message:{...final.message,...(tools.length?{tool_calls:tools}:{}),content,...(thinking?{thinking}:{})}}:
    {...final,response:content,...(thinking?{thinking}:{})};
}

module.exports={executionPolicy,readModelStream,createRepetitionDetector,parseModelPolicies};

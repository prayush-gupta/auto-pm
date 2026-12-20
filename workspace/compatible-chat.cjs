'use strict';
const MAX_RESPONSE=8*1024*1024;
function variants(key){
 const escaped=JSON.stringify(key).slice(1,-1),percent=encodeURIComponent(key);
 const unicode=key.split('').map(c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')).join('');
 const values=[key,escaped,escaped.replace(/\//g,'\\/'),percent,percent.replace(/%[0-9A-F]{2}/g,value=>value.toLowerCase()),Buffer.from(key).toString('base64'),unicode,unicode.replace(/[a-f]/g,c=>c.toUpperCase())];
 return [...new Set(values)].filter(Boolean).sort((a,b)=>b.length-a.length);
}
function sanitizer(key){
 const secrets=variants(key),prefixes=secrets.map(secret=>{
  const failure=Array(secret.length).fill(0);
  for(let i=1,k=0;i<secret.length;i++){while(k&&secret[i]!==secret[k])k=failure[k-1];if(secret[i]===secret[k])k++;failure[i]=k;}
  return failure;
 });
 return (value,partial=false)=>{
  let text=String(value??'');
  for(const secret of secrets)text=text.split(secret).join('[REDACTED]');
  if(partial){
   let hold=0;
   for(let n=0;n<secrets.length;n++){
    const secret=secrets[n],tail=text.slice(-Math.max(1,secret.length-1));let k=0;
    for(let i=0;i<tail.length;i++){const char=tail[i];while(k&&char!==secret[k])k=prefixes[n][k-1];if(char===secret[k])k++;if(k===secret.length)k=prefixes[n][k-1];}
    hold=Math.max(hold,k);
   }
   if(hold)text=text.slice(0,-hold);
  }
  return text.replace(/(authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\s,"}]+/gi,'$1[REDACTED]');
 };
}
function error(message,status){let capacity=false;try{const body=JSON.parse(message),code=body.error?.code||body.code;capacity=['context_length_exceeded','max_context_length_exceeded','context_window_exceeded'].includes(code);}catch{}return Object.assign(Error(message),{code:capacity?'PROVIDER_CONTEXT_LIMIT':'CLOSED_PROVIDER_ERROR',providerError:true,upstreamStatus:status,noRetry:true});}
async function boundedText(response,limit=MAX_RESPONSE){
 let text='',bytes=0;const decoder=new TextDecoder();
 for await(const chunk of response.body||[]){bytes+=chunk.length;if(bytes>limit)throw error('Provider response exceeded the supported response size.');text+=decoder.decode(chunk,{stream:true});}
 return text+decoder.decode();
}
function request(kind,body,stream){
 const messages=kind==='chat'?body.messages:[...(body.system?[{role:'system',content:body.system}]:[]),{role:'user',content:body.prompt}];
 const data={model:body.model,messages,stream};
 if(body.options?.temperature!==undefined)data.temperature=body.options.temperature;
 if(body.options?.num_predict!==undefined)data.max_tokens=body.options.num_predict;
 if(body.format)data.response_format=body.format==='json'?{type:'json_object'}:{type:'json_schema',json_schema:{name:'auto_pm_response',strict:true,schema:body.format}};
 if(stream)data.stream_options={include_usage:true};
 return data;
}
async function read(response,{kind,sanitize,onContent=async()=>{}}){
 if(!response.ok)throw error(sanitize(await boundedText(response,65536)).slice(0,16000)||'Provider returned HTTP '+response.status,response.status);
 let content='',model=null,usage=null,finish=null;
 if(response.headers.get('content-type')?.includes('text/event-stream')){
  const decoder=new TextDecoder();let pending='',terminal=false,total=0;
  async function frame(frame){
   const lines=frame.split('\n'),event=lines.find(l=>l.startsWith('event:'))?.slice(6).trim();
   const data=lines.filter(l=>l.startsWith('data:')).map(l=>l.slice(5).replace(/^ /,'')).join('\n');
   if(!data)return;
   if(terminal)throw error('Provider sent data after its terminal stream frame.');
   if(data.trim()==='[DONE]'){terminal=true;return;}
   let part;try{part=JSON.parse(data);}catch{throw error('Provider sent a malformed SSE data frame.');}
   if(part.error||event==='error')throw error(sanitize(typeof part.error==='string'?part.error:JSON.stringify(part.error??part)));
   if(part.model)model=sanitize(part.model);
   if(part.usage)usage=part.usage;
   const choice=part.choices?.[0];
   if(finish&&choice?.delta?.content)throw error('Provider sent output after its finish frame.');
   if(typeof choice?.delta?.content==='string')content+=choice.delta.content;
   if(choice?.finish_reason)finish=choice.finish_reason;
   await onContent(sanitize(content,true));
  }
  for await(const chunk of response.body){
   total+=chunk.length;if(total>MAX_RESPONSE)throw error('Provider stream exceeded the supported response size.');
   pending+=decoder.decode(chunk,{stream:true}).replace(/\r\n/g,'\n');
   // Normalize a CRLF split across chunks as well.
   pending=pending.replace(/\r\n/g,'\n');
   let at;while((at=pending.indexOf('\n\n'))>=0){const item=pending.slice(0,at);pending=pending.slice(at+2);await frame(item);}
   if(pending.length>1024*1024)throw error('Provider SSE frame exceeded the supported frame size.');
  }
  pending+=decoder.decode();if(pending.trim())await frame(pending);
  if(!terminal||!finish)throw error('Provider stream ended before terminal completion. Partial output is incomplete.');
 }else{
  let part;try{part=JSON.parse(await boundedText(response));}catch(e){if(e.providerError)throw e;throw error('Provider returned malformed JSON.');}
  if(part.error)throw error(sanitize(typeof part.error==='string'?part.error:JSON.stringify(part.error)));
  content=part.choices?.[0]?.message?.content;finish=part.choices?.[0]?.finish_reason;model=typeof part.model==='string'?sanitize(part.model):null;usage=part.usage;
  if(finish==='length')throw error('Provider output limit reached. Partial output is incomplete.');
  if(typeof content!=='string'||!finish)throw error('Provider did not return a completed chat response.');
 }
 const safe=sanitize(content);await onContent(safe);
 const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
 const result={done:true,done_reason:finish==='length'?'length':finish,model,provider:'openai_compatible',message:{role:'assistant',content:safe},response:safe,
  prompt_eval_count:count(usage?.prompt_tokens),eval_count:count(usage?.completion_tokens)};
 if(finish!=='stop'&&finish!=='length')throw error('Provider ended generation with finish_reason: '+sanitize(finish));
 return result;
}
module.exports={sanitizer,request,read,error};

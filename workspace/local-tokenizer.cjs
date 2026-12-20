'use strict';

// Tokenizer metadata is model-specific. Never cache message text or a project's tokens.
const counter=Symbol('local text tokenizer');
let cached;
function gemma4(info){
 const tokens=info['tokenizer.ggml.tokens'],merges=info['tokenizer.ggml.merges'];
 if(info['tokenizer.ggml.model']!=='gemma4'||info['tokenizer.ggml.add_space_prefix']||
    !Array.isArray(tokens)||!Array.isArray(merges)||!tokens.includes('▁')||!merges.length)return null;
 return bpe(tokens,merges,text=>Array.from(text.replaceAll(" ","\u2581")));
}
function bpe(tokens,merges,split){
 const ranks=new Map();
 for(let i=0;i<merges.length;i++)ranks.set(merges[i],i);
 const alphabet=new Set(tokens.filter(t=>t.length<=2));
 return text=>{
  const chars=split(text);
  const n=chars.length;
  if(!n)return 0;
  // Doubly linked symbols and a priority queue of adjacent merges. Ties go left.
  const prev=new Int32Array(n),next=new Int32Array(n),heap=[];
  const less=(a,b)=>a.rank<b.rank||(a.rank===b.rank&&a.i<b.i);
  function enqueue(i){
   if(i<0||next[i]>=n)return;
   const j=next[i],rank=ranks.get(chars[i]+' '+chars[j]);
   if(rank===undefined)return;
   const item={rank,i,j,end:next[j]};
   let k=heap.length;
   while(k>0){
    const parent=(k-1)>>1;
    if(!less(item,heap[parent]))break;
    heap[k]=heap[parent];k=parent;
   }
   heap[k]=item;
  }
  for(let i=n-1;i>=0;i--){prev[i]=i-1;next[i]=i+1;enqueue(i);}
  while(heap.length){
   const {i,j,end}=heap[0],last=heap.pop();
   if(heap.length){
    let k=0;
    while(k*2+1<heap.length){
     let child=k*2+1;
     if(child+1<heap.length&&less(heap[child+1],heap[child]))child++;
     if(!less(heap[child],last))break;
     heap[k]=heap[child];k=child;
    }
    heap[k]=last;
   }
   if(next[i]!==j||next[j]!==end)continue;
   chars[i]+=chars[j];next[i]=end;next[j]=-1;
   if(end<n)prev[end]=i;
   enqueue(prev[i]);enqueue(i);
  }
  let total=0;
  for(let i=0;i<n;i=next[i]){
   const s=chars[i];
   total+=s.length<=2&&Array.from(s).length===1&&!alphabet.has(s)?Buffer.byteLength(s):1;
  }
  return total;
 };
}
function qwen(info){
 const merges=info['tokenizer.ggml.merges'],tokens=info['tokenizer.ggml.tokens'];
 if(!Array.isArray(tokens)||!Array.isArray(merges)||!merges.length)return null;
 // Map UTF-8 to the GPT-2 alphabet before applying the model's merges.
 let extra=256;
 const alphabet=Array.from({length:256},(_,i)=>String.fromCodePoint(
  i>=33&&i<=126||i>=161&&i<=172||i>=174?i:extra++));
 if(!alphabet.every(c=>tokens.includes(c)))return null;
 const count=bpe(tokens,merges,text=>Array.from(Buffer.from(text),b=>alphabet[b]));
 const pieces=/'(?:s|t|re|ve|m|ll|d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/giu;
 return Object.assign(text=>{
  let total=0;
  for(const [piece] of text.matchAll(pieces))total+=count(piece);
  return total;
 },{method:'qwen_bpe_with_template_allowance'});
}
async function load(data,url,model,fetcher,signal){
 const info=data.model_info;
 const isQwen=info?.['tokenizer.ggml.model']==='gpt2'&&/^qwen[24]$/.test(info['tokenizer.ggml.pre']);
 if(!isQwen&&info?.['tokenizer.ggml.model']!=='gemma4')return;
 const key=JSON.stringify([url,model,data.modified_at]);
 if(cached?.key!==key){
  const promise=(async()=>{
   const response=await fetcher(url+'/api/show',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,verbose:true}),signal});
   if(!response.ok)return;
   const full=await response.json();
   if(full.modified_at!==data.modified_at)return;
   return (isQwen?qwen:gemma4)(full.model_info);
  })();
  cached={key,promise};
 }
 const entry=cached;
 const count=await entry.promise.catch(()=>null);
 if(!count&&cached===entry)cached=undefined;
 signal?.throwIfAborted();
 return count;
}
let encoding;
function portable(text){
 if(!encoding){
  encoding=require('gpt-tokenizer/encoding/o200k_base');
  encoding.setMergeCacheSize(0);
 }
 return encoding.countTokens(text,{disallowedSpecial:new Set()});
}
// Ollama decodes message images separately from the text prompt. Reserve
// a vision budget per PNG, keeping unknown formats on the text estimate.
function visionBudget(images){
 if(!Array.isArray(images)||!images.length)return null;
 let tokens=0;
 for(const image of images){
  if(typeof image!=='string'||!image.startsWith('iVBORw0KGgo')||image.length<44)return null;
  const header=Buffer.from(image.slice(0,44),'base64');
  if(header.length!==33||header.toString('ascii',12,16)!=='IHDR')return null;
  const w=header.readUInt32BE(16),h=header.readUInt32BE(20);
  if(!w||!h||w*h>16000000)return null;
  tokens+=Math.max(4096,Math.ceil(w/16)*Math.ceil(h/16))+64;
 }
 return tokens;
}
function measure(capacity,input){
 const count=capacity?.[counter]??portable;
 const messages=input.messages??[{content:input.system??''},{content:input.prompt??''}];
 let textTokens=0;
 for(const {role,content,...extra} of messages){
  textTokens+=count(typeof content==='string'?content:JSON.stringify(content??''));
  const vision=visionBudget(extra.images);
  if(vision!==null){textTokens+=vision;delete extra.images;}
  if(Object.keys(extra).length)textTokens+=count(JSON.stringify(extra));
 }
 let overheadTokens=16+12*messages.length;
 for(const value of [input.tools,input.images,typeof input.format==='object'&&input.format]){
  if(value)overheadTokens+=count(JSON.stringify(value));
 }
 const estimation=count===portable?'o200k_base_estimate':count.method??'gemma4_bpe_with_template_allowance';
 return {estimatedInputTokens:textTokens+overheadTokens,textTokens,overheadTokens,estimation};
}
module.exports={gemma4,load,measure,counter,portable};

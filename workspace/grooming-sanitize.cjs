'use strict';
// Clean prompt content only. Transport/model configuration and local provenance
// never pass through this function. Keep task/fact IDs needed by output contracts.
function text(value){
 return String(value).replace(/<!--[\s\S]*?-->/g,'')
  .replace(/!?\[([^\]\n]*)\]\([^)]*\)/g,'$1')
  .replace(/(?:https?|ftp|wss?):\/\/[^\s<>"'`\])}]+/gi,'')
  .replace(/(?:mailto:)[^\s<>"'`\])}]+/gi,'')
  .replace(/\/(?:doc|work_packages)\/[^\s<>"'`\])}]+/gi,'')
  .replace(/\bwww\.[^\s<>"'`\])}]+/gi,'')
  .replace(/\b(?:SHA-?256|hash|contentHash|manifestHash|fingerprint)\s*[:=]?\s*[a-f0-9]{32,128}\b/gi,'')
  .replace(/\b[a-f0-9]{32,128}\b/gi,'')
  .replace(/\\r\\n|\\n|(?:\/n)+(?=\s|$)/g,'\n')
  .split('\n').map(line=>line.replace(/[\t ]+/g,' ').trim()).filter(Boolean).join('\n').trim();
}
function data(value){
 if(typeof value==='string')return text(value);
 if(Array.isArray(value))return value.map(data);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value)
  .filter(([key])=>!/(?:hash|fingerprint|provenance|^url$|url$|^links?$|^_links$)/i.test(key))
  .map(([key,item])=>[key,data(item)]));
 return value;
}
function message(value){
 if(typeof value!=='string')return data(value);
 // Sanitize JSON values before encoding, preserving valid JSON and real line
 // breaks rather than corrupting its string escapes or structural contracts.
 try{return JSON.stringify(data(JSON.parse(value)));}catch{return text(value);}
}
function request(body){return {...body,
 ...(body.messages?{messages:body.messages.map(item=>({...item,content:message(item.content)}))}:{}),
 ...(typeof body.prompt==='string'?{prompt:message(body.prompt)}:{}),
 ...(typeof body.system==='string'?{system:message(body.system)}:{}),
 ...(typeof body.system_prompt==='string'?{system_prompt:message(body.system_prompt)}:{})};}
const wrap=infer=>body=>infer(request(body));
module.exports={text,data,message,request,wrap};

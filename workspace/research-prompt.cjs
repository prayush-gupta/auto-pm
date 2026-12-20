'use strict';

// Keep source IDs for citations. Link destinations and digests stay in storage.
const metadata=/^(?:_?links?|urls?|uris?|hrefs?|hash(?:es)?|sha(?:1|224|256|384|512)|digest|checksum|fingerprint|permalink|destinationUrl)$|(?:_|-)(?:urls?|uris?|hrefs?|links?|hash(?:es)?|sha\d+|digest|checksum|fingerprint)$|(?:Urls?|URLs?|Uris?|URIs?|Href|Links?|Hash(?:es)?|Sha\d+|SHA\d+|Digest|Checksum|Fingerprint)$/;
const evidence=/^(?:sources|references?|evidence|citations?|retained|ownerReferences|webFindings|findings|sharedGuidance|reusable|provenance|source_context|sourceContext|evidence_packet|evidencePacket|evidenceSources|sourceBindings|source_metadata)$/i;
const digestField=/(?:^|[_-])(?:hash(?:es)?|sha(?:-?\d+)?|digests?|checksums?|fingerprints?)$/i;
const isDigest=key=>digestField.test(key.replace(/([a-z0-9])([A-Z])/g,'$1_$2'));
const referenceLists=/^(sources|references|evidence|citations|retainedSources|ownerReferences|webFindings|findings|reusable|documents|approvedSources|upstream|background|evidenceSources|approvedDesigns|approvedViews)$/i;
function distinct(rows){
 const seen=new Set();
 return rows.filter(row=>{
  const key=JSON.stringify(row);
  if(seen.has(key))return false;
  seen.add(key);return true;
 });
}
function stripDigests(text){
 return text.replace(/(?:(?:sha-?(?:1|224|256|384|512)|hash|fingerprint|digest|checksum)\s*[:=]?\s*)?(?<![a-f0-9])[a-f0-9]{32,128}(?![a-f0-9])/gi,'');
}
function stripLinks(text){
 return stripDigests(text.replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g,'$1')
  .replace(/^\s*\[[^\]\n]+\]:\s*\S+.*$/gm,'')
  .replace(/(?:https?:\/\/|ftp:\/\/|www\.|mailto:|\/api\/(?:[^\s/]+)\/|\/(?:doc|work_packages)\/)[^\s<>"'`\]\)]+/gi,''));
}
function forModel(value,all=true,depth=0){
 if(typeof value==='string'){
  if(depth<6&&/^\s*[\[{]/.test(value)){
   try{
    const parsed=JSON.parse(value);
    const cleaned=JSON.stringify(forModel(parsed,all,depth+1));
    return cleaned===JSON.stringify(parsed)?value:cleaned;
   }catch{}
  }
  // Keep functional relative API paths in technical tasks.
  return all?stripLinks(value):stripDigests(value.replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g,'$1')
   .replace(/(?:https?:\/\/|ftp:\/\/|www\.|mailto:|\/(?:doc|work_packages)\/)[^\s<>"'`\]\)]+/gi,''));
 }
 if(Array.isArray(value))return value.map(v=>forModel(v,all,depth));
 if(!value||typeof value!=='object')return value;
 const clean=all||Object.hasOwn(value,'evidence_id')||Object.hasOwn(value,'sourceId')||Object.hasOwn(value,'source_id')||
  (Object.hasOwn(value,'excerpt')&&('url' in value||'hash' in value));
 const result=Object.fromEntries(Object.entries(value)
  .filter(([key,v])=>!isDigest(key)&&!(typeof v==='string'&&/^(?:source|document|outline|reference|evidence|citation|perma)?_?(?:url|uri|href|link)$/i.test(key))&&
   (!clean||!(metadata.test(key)||metadata.test(key.toLowerCase()))||key==='links'&&Array.isArray(v)&&v.every(item=>item&&typeof item==='object')))
  // Runner source files are executable inputs, not serialized evidence.
  .map(([key,v])=>[key,key==='source'&&value.architecture&&v&&typeof v==='object'&&!Array.isArray(v)
   ?v:forModel(v,clean||evidence.test(key),depth)]));
 for(const [key,rows] of Object.entries(result)){
  if(referenceLists.test(key)&&Array.isArray(rows))result[key]=distinct(rows);
 }
 // The Runner has already verified the frozen request against the live
 // story. Keep one copy of each identical record on the wire.
 if(result.request?.work_package&&result.context?.story){
  const same=require('node:util').isDeepStrictEqual;
  const story=result.context.story;
  if(same(result.request.work_package,story))delete result.request.work_package;
  if(result.native?.criteria&&same(result.native.criteria,story.acceptance_criteria))delete result.native.criteria;
  if(result.architecture&&same(result.architecture,result.context.architecture))delete result.architecture;
 }
 if(result.task&&result.payload&&result.messages?.length===1&&result.messages[0]?.role==='user'&&result.messages[0].content===result.task)result.messages=[];
 return result;
}
function summarize(value){
 if(typeof value==='string'){
  if(!/(?:approvedDesigns|approvedViews|approvedUx|foundationScope)/.test(value)||!/^\s*[\[{]/.test(value))return value;
  try{return JSON.stringify(summarize(JSON.parse(value)));}catch{return value;}
 }
 if(!value||typeof value!=='object'||value.locked||value.protected)return value;
 if(Array.isArray(value))return value.map(summarize);
 const out=Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='source'||k==='schema'||k==='responseContract'?v:summarize(v)]));
 const purpose=require('./context-purpose.cjs');
 if(!out.architecture&&Array.isArray(out.approvedDesigns)&&out.approvedDesigns.length&&out.approvedDesigns.every(d=>d?.kind&&d.spec&&!d.protected&&!d.locked)){
  out.architecture=purpose.prepare(out.approvedDesigns,'architecture');
  delete out.approvedDesigns;
 }
 if(Array.isArray(out.approvedViews))out.approvedViews=distinct(out.approvedViews.map(view=>{
  if(!view?.spec||view.protected||view.locked)return view;
  const {css,wireframe,renderInstructions,assets,...spec}=view.spec;
  return {...view,spec};
 }));
 if(out.foundationScope?.baseline){
  const compact=purpose.foundationReferences(out.foundationScope,out.manifest);
  if(JSON.stringify(compact).length<JSON.stringify(out.foundationScope).length)out.foundationScope=compact;
 }
 if(out.approvedUx&&Array.isArray(out.mandatoryFoundationCoverage)&&out.manifest)out.approvedUx=purpose.inventoryUx(out.approvedUx);
 return out;
}
function cleanMessage(message){
 return {...message,content:forModel(message.content)};
}
function request(body,role,enabled=true){
 const all=['research','webResearch','writer','reviewer','intake','assistant'].includes(role);
 const clean=value=>{
  const result=forModel(value,all);
  return enabled?summarize(result):result;
 };
 return {...body,...(body.messages?{messages:body.messages.map(m=>{const content=clean(m.content);return content===m.content?m:{...m,content};})}:{}),
  ...(body.prompt!==undefined?{prompt:clean(body.prompt)}:{}),...(body.system!==undefined?{system:clean(body.system)}:{})};
}
module.exports={cleanMessage,stripLinks,forModel,request};

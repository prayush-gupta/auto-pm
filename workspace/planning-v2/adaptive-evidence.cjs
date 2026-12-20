'use strict';
function split(input){
 if(!Array.isArray(input.sections)||!input.sections.length)return null;
 if(input.sections.length>1){const middle=Math.ceil(input.sections.length/2);return [input.sections.slice(0,middle),input.sections.slice(middle)].map(sections=>({...input,sections}));}
 const section=input.sections[0],text=section.text;
 // Keep the original source section identity: both fragments cite the same
 // approved evidence. Bound splitting rather than discard or truncate content.
 if(typeof text!=='string'||text.length<512)return null;
 const middle=Math.floor(text.length/2);
 const boundary=text.lastIndexOf('\n',middle);
 const at=boundary>text.length*.25?boundary+1:middle;
 return [text.slice(0,at),text.slice(at)].map(text=>({...input,sections:[{...section,text}]}));
}
async function recover(input,invoke,{onSplit=async()=>{},depth=0,maxDepth=8}={}){
 try{return await invoke(input);}catch(error){
  if(!require('../inference-orchestrator.cjs').canSplit(error))throw error;
  const parts=depth<maxDepth?split(input):null;
  if(!parts)throw Object.assign(Error('Planning could not fit a minimal evidence fragment into the pinned model budget; saved progress is retained.'),{code:'PLANNING_MINIMUM_BATCH_LIMIT',cause:error});
  await onSplit({depth:depth+1,fragments:parts.length});
  const outputs=[];
  for(const part of parts)outputs.push(await recover(part,invoke,{onSplit,depth:depth+1,maxDepth}));
  return {epics:outputs.flatMap(o=>o.epics),uncertainty:outputs.flatMap(o=>o.uncertainty||[])};
 }
}
module.exports={split,recover};

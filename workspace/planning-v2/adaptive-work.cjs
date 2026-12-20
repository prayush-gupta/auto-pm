'use strict';
const {canSplit}=require('../inference-orchestrator.cjs');
function minimum(key,cause){return Object.assign(Error('Planning '+key+' could not fit one minimal work comparison into the saved model budget; saved progress is retained.'),{code:'PLANNING_MINIMUM_BATCH_LIMIT',planningStage:key,cause});}
async function recover(key,input,invoke,{onSplit=async()=>{},depth=0,maxDepth=10}={}){
 try{return await invoke(input);}catch(error){
  const duplicate=key==='storyDependencies'&&input.producers.length>1&&!error.noRetry&&!error.providerError&&!error.disposition&&
   (error.code==='PLANNING_DUPLICATE_LINK'||error.message==='$.links contains duplicate entries');
  if(!duplicate&&!canSplit(error))throw error;
  if(depth>=maxDepth)throw minimum(key,error);
  const options={onSplit,depth:depth+1,maxDepth};
  if(key==='workDedup'){
   // Independent halves would miss duplicates across their boundary. Compare
   // every pair on recovery; merge() unions overlapping equivalence groups.
   if(input.work.length<3)throw minimum(key,error);
   await onSplit({key,depth:depth+1,items:input.work.length,strategy:'pairwise'});
   const groups=[];
   for(let i=0;i<input.work.length;i++)for(let j=i+1;j<input.work.length;j++)groups.push(...(await recover(key,{...input,work:[input.work[i],input.work[j]]},invoke,options)).groups);
   return {groups};
  }
  if(key==='sliceCoverage'){
   const obligations=input.work.flatMap(w=>w.obligations.map(o=>({work:w,obligation:o})));
   if(obligations.length<2)throw minimum(key,error);
   await onSplit({key,depth:depth+1,items:obligations.length,field:'obligations'});
   const at=Math.ceil(obligations.length/2),coverage={};
   for(const part of [obligations.slice(0,at),obligations.slice(at)]){
    const byWork=new Map();for(const row of part){if(!byWork.has(row.work.id))byWork.set(row.work.id,{...row.work,obligations:[]});byWork.get(row.work.id).obligations.push(row.obligation);}
    const output=await recover(key,{...input,work:[...byWork.values()]},invoke,options);Object.assign(coverage,output.coverage);
   }
   return {coverage};
  }
  if(key==='sliceQuality'){
   if(input.mode==='overlap'){
    if(input.stories.length<3)throw minimum(key,error);
    await onSplit({key,depth:depth+1,items:input.stories.length,strategy:'pairwise'});
    const findings=[];
    for(let i=0;i<input.stories.length;i++)for(let j=i+1;j<input.stories.length;j++)findings.push(...(await recover(key,{...input,stories:[input.stories[i],input.stories[j]]},invoke,options)).findings);
    return {findings};
   }
   if(input.work.length<2)throw minimum(key,error);
   const at=Math.ceil(input.work.length/2),findings=[];
   await onSplit({key,depth:depth+1,items:input.work.length,field:'work'});
   for(const work of [input.work.slice(0,at),input.work.slice(at)]){
    const allowed=new Set(work.flatMap(w=>w.obligations.map(o=>o.id)));
    const stories=input.stories.map(s=>({...s,deliverySlices:s.deliverySlices.map(d=>({...d,obligationIds:d.obligationIds.filter(id=>allowed.has(id))})).filter(d=>d.obligationIds.length)})).filter(s=>s.deliverySlices.length);
    findings.push(...(await recover(key,{...input,work,stories},invoke,options)).findings);
   }
   return {findings};
  }
  const fields=key==='storyDependencies'?['producers','consumers']:['masterStories','sliceStories','sliceDrafts'].includes(key)?['work']:key==='storyCategories'?['stories']:[];
  const field=fields.filter(f=>input[f]?.length>1).sort((a,b)=>input[b].length-input[a].length)[0];
  if(!field)throw minimum(key,error);
  const at=Math.ceil(input[field].length/2),parts=[input[field].slice(0,at),input[field].slice(at)];
  await onSplit({key,depth:depth+1,field,items:input[field].length});
  const outputs=[];for(const items of parts){const part={...input,[field]:items};if(key==='sliceDrafts')part.reviewFeedback=require('./work-first-v3.cjs').feedbackForBatch(input.reviewFeedback,items);outputs.push(await recover(key,part,invoke,options));}
  const outputKey=key==='storyDependencies'?'links':['masterStories','sliceStories','sliceDrafts'].includes(key)?'stories':'groups';
  return {[outputKey]:outputs.flatMap(o=>o[outputKey])};
 }
}
module.exports={recover};

 'use strict';
const normalize=value=>String(value||'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const unique=(values,key=normalize)=>[...new Map(values.map(value=>[key(value),value])).values()];
function assumptions(issues){
 const groups=new Map();
 for(const issue of issues||[]){
  const key=normalize(issue.issue),prior=groups.get(key);
  if(!prior){groups.set(key,structuredClone(issue));continue;}
  prior.affectedItems=unique([...(prior.affectedItems||[]),...(issue.affectedItems||[])]);
  prior.references=unique([...(prior.references||[]),...(issue.references||[])],ref=>ref.sectionId);
  prior.approvalRequired=prior.approvalRequired||issue.approvalRequired;
 }
 return [...groups.values()];
}
// Apply before assigning identities or approving a revision. Never rewrite published runs.
function combineStoryBatches(outputs){
 // Preserve distinct proposals even when their titles match. Project-wide review
 // reports overlap; similarity is never permission to merge their scopes.
 return {stories:outputs.flatMap(output=>structuredClone(output.stories)),uncertainty:assumptions(outputs.flatMap(output=>output.uncertainty||[]))};
}
module.exports={combineStoryBatches,assumptions};

'use strict';
// This exact gate is already enforced by readiness.admission. Resolving its
// planning annotation does not mark Foundation Ready or permit feature execution.
function resolveKnownPolicy(run,foundationEpicId){
 const output=structuredClone(run.output),items=output.epics||output.stories||[],resolved=[];
 const foundation=item=>item.id===foundationEpicId||item.memberIds?.includes(foundationEpicId)||(item.storyGuidance||'').includes('Auto-PM Foundation Epic.')||item.memberEpics?.some(foundation);
 const affectedItem=value=>items.find(item=>item.id===value||item.title===value||item.memberIds?.includes(value)||item.memberEpics?.some(original=>original.id===value||original.title===value));
 const resolve=issue=>{
  if(issue.approvalRequired&&/^Dependency on Foundation Ready[.!]?$/i.test(issue.issue.trim())&&issue.affectedItems.length&&issue.affectedItems.every(id=>{const item=affectedItem(id);return item&&!foundation(item);})&&!(run.stage==='stories'&&(!run.snapshot?.epic||foundation(run.snapshot.epic)))){
   resolved.push(issue.issue);return {...issue,approvalRequired:false};
  }
  return issue;
 };
 output.uncertainty=(output.uncertainty||[]).map(resolve);
 for(const item of items)item.uncertainty=(item.uncertainty||[]).map(resolve);
 return {output,resolved};
}
module.exports={resolveKnownPolicy};

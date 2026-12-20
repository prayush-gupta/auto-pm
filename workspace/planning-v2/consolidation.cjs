const {validate,schemas}=require('./contracts.cjs');
const unique=values=>[...new Set(values)];
function combine(epics,response){
 validate(schemas.consolidationOutput,response);
 const originals=new Map(epics.map(epic=>[epic.id,epic])),seen=new Set();
 const groups=response.groups.map(group=>{
  const members=group.memberIds.map(id=>{if(!originals.has(id))throw Error('Consolidation references an unknown Epic');if(seen.has(id))throw Error('An Epic belongs to multiple consolidation groups');seen.add(id);return originals.get(id);});
  if(members.some(e=>(e.storyGuidance||'').includes('Auto-PM Foundation Epic.'))&&members.some(e=>!(e.storyGuidance||'').includes('Auto-PM Foundation Epic.')))throw Error('Keep the Foundation Epic separate from feature outcomes');
  const refs=[...new Map(members.flatMap(e=>e.references).map(r=>[r.sectionId,r])).values()];
  const uncertainty=members.flatMap(e=>e.uncertainty);
  const scope=unique(members.flatMap(e=>e.scope)),exclusions=unique(members.flatMap(e=>e.exclusions));
  const collisions=scope.filter(item=>exclusions.some(excluded=>excluded.trim().toLowerCase()===item.trim().toLowerCase()));
  if(collisions.length)uncertainty.push({issue:'Combined scope also appears in an exclusion: '+collisions.join('; '),affectedItems:group.memberIds,references:refs,approvalRequired:true});
  return {title:group.title,purpose:group.purpose,scope,exclusions,references:refs,
   storyGuidance:unique([group.storyGuidance,...members.map(e=>e.storyGuidance),...members.flatMap(e=>e.storyPlans||[])]).join('\n\n'),uncertainty,
   memberIds:group.memberIds,rationale:group.rationale,memberEpics:members.map(e=>structuredClone(e))};
 });
 if(seen.size!==originals.size)throw Error('Consolidation omitted '+epics.filter(e=>!seen.has(e.id)).map(e=>e.title).join('; ')+'. Every input Epic must be included exactly once');
 return {epics:groups,uncertainty:response.uncertainty,consolidationCoverage:{originalCount:epics.length,groupCount:groups.length,coveredCount:seen.size}};
}
const epicFields=epic=>Object.fromEntries(['title','purpose','scope','exclusions','references','storyGuidance','uncertainty'].map(key=>[key,epic[key]]));
module.exports={combine,epicFields};

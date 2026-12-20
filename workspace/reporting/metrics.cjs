'use strict';
// All metrics consume one complete, current OpenProject read. Never infer status IDs.
const id=(r,k)=>Number(r._links?.[k]?.href?.match(/\/(\d+)\/?$/)?.[1])||null;
function hours(value){
 if(value===null||value===undefined)return null;
 const m=/^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
 if(!m)return null;
 const n=Number(m[1]||0)*24+Number(m[2]||0)+Number(m[3]||0)/60+Number(m[4]||0)/3600;
 return n>0?n:null;
}
function normalize(rows,{types,statuses,policy={}}){
 const taskIds=policy.taskTypeIds||types.filter(t=>t.name.toLowerCase()==='task').map(t=>t.id);

 const closed=new Set(statuses.filter(s=>s.isClosed===true).map(s=>s.id));
 const cancelled=new Set(policy.excludedStatusIds||[]);
 const typeNames=new Map(types.map(t=>[t.id,t.name])),statusNames=new Map(statuses.map(s=>[s.id,s.name]));
 const normalized=rows.map(r=>({id:r.id,parent:id(r,'parent'),subject:r.subject,typeId:id(r,'type'),type:typeNames.get(id(r,'type'))||'Unavailable',statusId:id(r,'status'),status:statusNames.get(id(r,'status'))||'Unavailable',closed:closed.has(id(r,'status')),isTask:taskIds.includes(id(r,'type')),eligible:taskIds.includes(id(r,'type'))&&!cancelled.has(id(r,'status')),effort:hours(r.estimatedTime),trackerPercentage:r.percentageDone??null,start:r.startDate||r.date||null,end:r.dueDate||r.date||null,milestone:types.find(t=>t.id===id(r,'type'))?.isMilestone===true,assignee:r._links?.assignee?.title||null,updatedAt:r.updatedAt||null,risk:policy.riskTypeId===id(r,'type')?{...Object.fromEntries(Object.entries(policy.riskFields||{}).map(([k,v])=>[k,r[v]??null])),subject:r.subject,owner:(policy.riskFields?.owner?r[policy.riskFields.owner]:null)||r._links?.responsible?.title||r._links?.assignee?.title||null}:policy.riskField?r[policy.riskField]??null:null}));
 const ids=new Set(normalized.map(r=>r.id));if(ids.size!==rows.length)throw Error('Duplicate work package IDs');
 for(const row of normalized){const seen=new Set([row.id]);let p=row.parent;while(p&&ids.has(p)){if(seen.has(p))throw Error('Cyclic tracker hierarchy');seen.add(p);p=normalized.find(r=>r.id===p).parent;}}
 for(const r of normalized){
  r.undated=!r.start||!r.end;
  r.endExclusive=r.end?new Date(Date.parse(r.end+'T00:00:00Z')+86400000).toISOString().slice(0,10):null;
  const ancestors=[],lineage=[r];let parent=normalized.find(n=>n.id===r.parent);
  while(parent){lineage.push(parent);ancestors.unshift(parent.subject);parent=normalized.find(n=>n.id===parent.parent);}
  const epic=lineage.find(n=>n.type.toLowerCase()==='epic'),story=lineage.find(n=>['user story','story'].includes(n.type.toLowerCase()));
  r.epicId=epic?.id||null;r.epic=epic?.subject||null;r.storyId=story?.id||null;r.story=story?.subject||null;r.rootId=lineage.at(-1).id;
  r.hierarchyLabel=[...ancestors,r.subject+' (#'+r.id+')'].join(' / ');
 }
 const parents=new Set();for(const r of normalized.filter(r=>r.isTask)){let p=normalized.find(n=>n.id===r.parent);while(p){parents.add(p.id);p=normalized.find(n=>n.id===p.parent);}}
 for(const r of normalized)if(parents.has(r.id))r.eligible=false;
 return normalized;
}
function rollup(rows,ancestor=null){
 const byId=new Map(rows.map(r=>[r.id,r]));
 const under=r=>{if(ancestor===null)return true;const seen=new Set();let n=r;while(n&&!seen.has(n.id)){if(n.id===ancestor)return true;seen.add(n.id);n=byId.get(n.parent);}return false;};
 // A Task with Task descendants is not terminal. Intermediate Story/Epic effort never contributes.
 const taskParents=new Set();for(const r of rows.filter(r=>r.eligible)){let p=byId.get(r.parent);const seen=new Set();while(p&&!seen.has(p.id)){seen.add(p.id);taskParents.add(p.id);p=byId.get(p.parent);}}
 const tasks=rows.filter(r=>r.eligible&&!taskParents.has(r.id)&&under(r));
 const estimated=tasks.filter(t=>Number.isFinite(t.effort)&&t.effort>0),closed=tasks.filter(t=>t.closed);
 const totalEffort=estimated.reduce((s,t)=>s+t.effort,0),closedEffort=estimated.filter(t=>t.closed).reduce((s,t)=>s+t.effort,0);
 return {total:tasks.length,closed:closed.length,estimated:estimated.length,estimateCoverage:tasks.length?estimated.length/tasks.length:null,totalEffort,closedEffort,completion:tasks.length&&estimated.length===tasks.length&&totalEffort>0?100*closedEffort/totalEffort:null};
}
module.exports={id,hours,normalize,rollup};

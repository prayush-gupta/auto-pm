'use strict';
const path=require('node:path').posix;
function analyze(records){
 const key=r=>r.source_id+':'+r.id,byKey=new Map(records.map(r=>[key(r),r])),aliases=new Map(),paths=new Map(),neighbors=new Map(records.map(r=>[key(r),new Set()]));
 const add=(map,name,r)=>{if(!map.has(name))map.set(name,new Map());map.get(name).set(key(r),r);};
 for(const r of records){add(aliases,r.id,r);if(r.metadata?.workPackageId!==undefined)add(aliases,'wp:'+r.metadata.workPackageId,r);if(r.metadata?.path){add(paths,'source:'+r.source_id+':'+r.metadata.path,r);if(r.metadata.repository)add(paths,'repo:'+r.metadata.repository+':'+r.metadata.path,r);}}
 const edges=[],edgeKeys=new Set(),findings=[];
 const connect=(a,b,relationship)=>{const identity=key(a)+'>'+key(b);if(edgeKeys.has(identity))return;edgeKeys.add(identity);edges.push({from:key(a),to:key(b),relationship,confirmed:true});neighbors.get(key(a)).add(key(b));neighbors.get(key(b)).add(key(a));};
 for(const r of records){
  for(const ref of r.metadata?.references||[]){const text=String(ref),targets=new Map(aliases.get(text)||[]),wp=/\/(\d+)$/.exec(text)?.[1];if(wp)for(const [k,v] of aliases.get('wp:'+wp)||[])targets.set(k,v);targets.delete(key(r));if(targets.size===1)connect(r,targets.values().next().value,'explicit_reference');}
  for(const statement of r.metadata?.imports||[]){const name=/(?:from\s*['"]|require\(['"]|import\s*['"])([^'"]+)/.exec(statement)?.[1];if(!name?.startsWith('.'))continue;
   const target=path.normalize(path.join(path.dirname(r.metadata.path||r.id),name)),targets=new Map();
   for(const candidate of [target,target+'.js',target+'.cjs',target+'.ts',target+'/index.js'])for(const namespace of ['source:'+r.source_id,...(r.metadata.repository?['repo:'+r.metadata.repository]:[])])for(const [k,v] of paths.get(namespace+':'+candidate)||[])targets.set(k,v);
   targets.delete(key(r));if(targets.size===1)connect(r,targets.values().next().value,'static_import');
  }
 }
 // Compute connected components once; do not walk the same graph per record.
 const components=new Map();for(const start of byKey.keys()){
  if(components.has(start))continue;const members=[],counts=new Map(),pending=[start],visited=new Set();
  while(pending.length){const id=pending.pop();if(visited.has(id))continue;visited.add(id);members.push(id);const type=byKey.get(id).content_type;counts.set(type,(counts.get(type)||0)+1);for(const next of neighbors.get(id))if(!visited.has(next))pending.push(next);}
  for(const id of members)components.set(id,counts);
 }
 const gap=(r,kind,message)=>findings.push({id:key(r),title:r.title,kind,confidence:'coverage_gap',reviewRequired:true,message:message+' This describes your accessible evidence window, not proof that work is absent.'});
 for(const r of records){const counts=components.get(key(r)),linked=type=>(counts.get(type)||0)>(r.content_type===type?1:0);
  if(r.content_type==='requirement'&&!linked('work_package'))gap(r,'requirement_without_linked_work_package','No explicit work-package evidence is linked.');
  if(r.content_type==='work_package'&&!linked('code'))gap(r,'work_package_without_linked_implementation','No explicit implementation evidence is linked.');
  if(r.content_type==='code'&&!linked('requirement'))gap(r,'implementation_without_linked_requirement','No explicit requirement evidence is linked.');
  if(r.content_type==='code'&&!linked('test'))gap(r,'implementation_without_linked_test','No explicit testing evidence is linked.');
  if(r.content_type==='work_package'&&r.metadata?.acceptanceCriteriaPresent===false)gap(r,'acceptance_criteria_not_identified','No supported acceptance-criteria section was identified.');
  if(r.metadata?.testStatus==='failed')findings.push({id:key(r),title:r.title,kind:'failing_test',confidence:'source_reported',reviewRequired:true});
  if(r.content_type==='work_package'&&r.metadata?.workPackageClosed===true&&(!linked('code')||!linked('test')))gap(r,'completed_work_package_without_supporting_evidence','The tracker explicitly reports a closed status, but linked implementation or test evidence is missing.');
  if(r.has_prior_version&&neighbors.get(key(r)).size)findings.push({id:key(r),title:r.title,kind:'component_change_impact',confidence:'confirmed_relationship',reviewRequired:true,affectedRecords:[...neighbors.get(key(r))],message:'This record has an earlier published version. Review its explicitly linked components for impact; a confirmed dependency is not proof of a defect.'});
 }
 return {nodes:records.map(r=>({id:key(r),title:r.title,type:r.content_type,version:r.version,updatedAt:r.updated_at})),edges,findings};
}
module.exports={analyze};

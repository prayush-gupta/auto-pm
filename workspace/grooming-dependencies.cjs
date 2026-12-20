const wpPath=id=>'/api/v3/work_packages/'+id;
const linkId=(row,key)=>Number(row._links?.[key]?.href?.split('/').pop());
async function collection(tracker,path){
 const rows=[],seen=new Set();let next=path;
 while(next){
  if(!next.startsWith('/api/v3/')||seen.has(next)||seen.size>=50)throw Error('Invalid tracker pagination');seen.add(next);
  const page=await tracker('GET',next),elements=page._embedded?.elements;
  if(!Array.isArray(elements))throw Error('Missing tracker collection');rows.push(...elements);
  next=page._links?.nextByOffset?.href||null;
  if(!next&&page.total!==undefined&&rows.length<page.total)throw Error('Incomplete tracker collection');
 }
 return rows;
}
function validateLinks(links,storyId,candidates){
 if(!Array.isArray(links)||links.length>12)throw Error('Dependency links must be a list of at most 12 items');
 const seen=new Set();
 for(const link of links){
  if(!link||Object.keys(link).sort().join(',')!=='reason,work_package_id'||!Number.isSafeInteger(link.work_package_id)||link.work_package_id===storyId||!candidates.some(c=>c.id===link.work_package_id)||typeof link.reason!=='string'||!link.reason.trim()||link.reason.length>1500||seen.has(link.work_package_id))throw Error('Invalid, duplicate or unresolved dependency');
  seen.add(link.work_package_id);
 }
 return links;
}
async function candidates(tracker,projectId){
 const filters=encodeURIComponent(JSON.stringify([{project:{operator:'=',values:[String(projectId)]}}]));
 return (await collection(tracker,'/api/v3/work_packages?filters='+filters+'&pageSize=100')).filter(w=>linkId(w,'project')===projectId&&w._links.type?.title?.toLowerCase()==='user story').map(w=>({id:w.id,title:w.subject}));
}
async function relations(tracker,id){return collection(tracker,wpPath(id)+'/relations');}
function requiredTargets(rows,id){return [...new Set(rows.flatMap(r=>r.type==='requires'&&linkId(r,'from')===id?[linkId(r,'to')]:r.type==='required'&&linkId(r,'to')===id?[linkId(r,'from')]:r.type==='blocks'&&linkId(r,'to')===id?[linkId(r,'from')]:r.type==='blocked'&&linkId(r,'from')===id?[linkId(r,'to')]:[]))];}
async function membership(db,projectId,workPackageId){
 if(!db)return null; // Pure tracker clients can operate without a Workspace.
 const scope=require('./feature-tracker-scope.cjs');
 const owner=await scope.resolveOwner(db,projectId,workPackageId);
 if(!owner)throw Error('No active Feature owns this work package in the selected destination.');
 return Object.assign(new Set(await scope.ownedIds(db,owner.id)),{featureId:owner.id});
}
async function plan({db,tracker,workPackageId,projectId,expectedVersion,links}){
 const owned=await membership(db,projectId,workPackageId);
 const story=await tracker('GET',wpPath(workPackageId));
 if(story.id!==workPackageId||linkId(story,'project')!==projectId||!['user story','task'].includes(story._links.type?.title?.toLowerCase())||story.lockVersion!==expectedVersion)throw Error('Dependency story identity or revision changed');
 const targets=[];
 for(const id of [...new Set((links||[]).map(l=>l?.work_package_id))]){
  if(!Number.isSafeInteger(id)||id<1)throw Error('Invalid dependency ID');
  if(owned&&!owned.has(id))throw Error('Dependency target belongs to another Feature or is unclaimed.');
  const target=await tracker('GET',wpPath(id));
  if(target.id!==id||linkId(target,'project')!==projectId||!['user story','task'].includes(target._links.type?.title?.toLowerCase()))throw Error('Dependency must be an existing story in this project');
  targets.push({id});
 }
 validateLinks(links,workPackageId,targets);
 const existing=requiredTargets(await relations(tracker,workPackageId),workPackageId),missing=links.filter(l=>!existing.includes(l.work_package_id));
 // A Requires edge is story -> prerequisite. Reject any prerequisite path back to the story.
 const visited=new Set(),pending=missing.map(l=>l.work_package_id);
 while(pending.length){const id=pending.pop();if(id===workPackageId)throw Object.assign(Error('Dependency would create a cycle'),{code:'GROOMING_VALIDATION_FINDING',generated_output:links});if(visited.has(id))continue;if(visited.size>=200)throw Object.assign(Error('Dependency graph exceeds validation limit'),{code:'GROOMING_VALIDATION_FINDING',generated_output:links});visited.add(id);pending.push(...requiredTargets(await relations(tracker,id),id));}
 return {missing,existing};
}
async function apply(options){
 const {tracker,workPackageId,links}=options;
 // This operation only adds Requires relations. Existing/manual relations are retained.
 await plan(options);
 const receipts=[];
 for(const link of links){
  if(requiredTargets(await relations(tracker,workPackageId),workPackageId).includes(link.work_package_id)){receipts.push({work_package_id:link.work_package_id,existing:true});continue;}
  try{await tracker('POST',wpPath(workPackageId)+'/relations',{type:'requires',description:link.reason,_links:{to:{href:wpPath(link.work_package_id)}}});}
  catch(error){
   if(!requiredTargets(await relations(tracker,workPackageId),workPackageId).includes(link.work_package_id)){
    // OpenProject also checks hierarchy-related cycles that are absent from
    // the explicit relation graph. Retain this rejected model suggestion as
    // an advisory finding, just like a cycle found by plan().
    if(/OpenProject 422:.*circular dependency/i.test(error.message))throw Object.assign(Error('OpenProject rejected a dependency that would create a cycle'),{code:'GROOMING_VALIDATION_FINDING',generated_output:{links,applied:receipts,rejected:link}});
    throw error;
   }
  }
  if(!requiredTargets(await relations(tracker,workPackageId),workPackageId).includes(link.work_package_id))throw Error('Dependency write did not verify');
  receipts.push({work_package_id:link.work_package_id,verified:true});
 }
 const current=await tracker('GET',wpPath(workPackageId));
 return {ok:true,data:{id:current.id,lockVersion:current.lockVersion},relations:receipts};
}
module.exports={membership,collection,candidates,validateLinks,requiredTargets,plan,apply};

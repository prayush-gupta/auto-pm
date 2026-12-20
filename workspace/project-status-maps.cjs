'use strict';
const {collection}=require('./planning-v2/publication.cjs');
const {hash}=require('./planning-modes.cjs');
const defaults=Object.freeze({started:'Idea',ready:'Groomed',clarification:'Needs Clarification',failed:'Failed'});
function resolve(rows,preferred={}){
 const mapping={};
 for(const [role,name] of Object.entries({...defaults,...preferred})){
  if(!Object.hasOwn(defaults,role))continue;
  const matches=rows.filter(s=>s.isActive!==false&&typeof s.name==='string'&&s.name.trim().toLowerCase()===String(name).trim().toLowerCase());
  if(matches.length!==1||!Number.isSafeInteger(matches[0].id)||matches[0].id<1)throw Error('Enable exactly one OpenProject status for '+role+': '+name);
  mapping[role]=matches[0].name;
 }
 if(new Set(Object.values(mapping).map(n=>n.toLowerCase())).size!==Object.keys(mapping).length)throw Error('Grooming workflow statuses must be distinct');
 return mapping;
}
function runner(settings=require('./runtime.cjs').current()){
 if(!settings.runnerToken)throw Error('Configure the Runner connection before enabling project grooming');
 return async(method,projectId,mapping)=>{
  if(!Number.isSafeInteger(projectId)||projectId<1)throw Error('Verified tracker project identity required');
  const response=await require('./http-client.cjs').fetch(settings.runnerUrl+'/v1/status-maps/'+projectId,{method,redirect:'error',headers:{Authorization:'Bearer '+settings.runnerToken,'Content-Type':'application/json'},...(mapping?{body:JSON.stringify(mapping)}:{}),timeoutMs:15000,idleTimeoutMs:15000});
  let value;try{value=await response.json();}catch{throw Error('Runner status-map response was not valid JSON');}
  if(method==='GET'&&response.status===409&&value.error?.code==='unmapped_project')return null;
  if(!response.ok)throw Error('Runner status-map registration returned HTTP '+response.status);
  return value;
 };
}
async function ensure(projectId,{call=require('./planning-setup.cjs').tracker({projectId}),request=runner(),preferred,catalogue}={}){
 const project=await call('GET','/api/v3/projects/'+projectId);
 if(project?.id!==projectId||project.active!==true)throw Error('Status-map project identity or availability changed');
 const rows=catalogue||await collection(call,'/api/v3/statuses'),existing=await request('GET',projectId);
 const inherited={...defaults};
 for(const [role,name] of Object.entries(existing||{}))if(Object.hasOwn(defaults,role)&&rows.some(s=>s.isActive!==false&&String(s.name).trim().toLowerCase()===String(name).trim().toLowerCase()))inherited[role]=name;
 const mapping=resolve(rows,preferred||inherited);
 if(!existing||hash(existing)!==hash(mapping))await request('PUT',projectId,mapping);
 const verified=await request('GET',projectId);
 if(!verified||hash(verified)!==hash(mapping))throw Error('Runner status-map readback did not verify for the bound project');
 return mapping;
}
async function readyProjects(pool,{call:provided,request=runner(),trackerProjectId,repairAll=false}={}){
 const rows=(await pool.query(`SELECT p.id,p.parent_project_id,p.state,p.content,m.tracker_project_id,m.mode,m.draining,
 c.archived_at AS parent_archived,
 pm_workspace.effective_tracker(p.binding_mode,p.tracker_override_id,c.tracker_project_id) AS effective,
 ARRAY(SELECT wp_id FROM pm_live.grooming_packages WHERE project_id=m.tracker_project_id) AS packages,
 EXISTS(SELECT 1 FROM pm_live.grooming_destinations d WHERE d.project_id=m.tracker_project_id) AS scan_eligible
 FROM pm_workspace.features p LEFT JOIN pm_planning.project_modes m ON m.project_id=p.id
 LEFT JOIN pm_workspace.projects c ON c.id=p.parent_project_id
 ORDER BY p.id`)).rows;
 const owners=new Map(),preferences=new Map(),registered=new Map();
 for(const row of rows){
  for(const id of [row.tracker_project_id,row.content.openProject?.id,row.content.settings?.openProjectId].map(Number).filter(n=>Number.isSafeInteger(n)&&n>0)){
   if(!owners.has(id))owners.set(id,new Set());
   owners.get(id).add(row.parent_project_id?'project:'+row.parent_project_id:'legacy:'+row.id);
   if(row.content.openProject?.statusMap){
    if(!preferences.has(id))preferences.set(id,new Map());
    preferences.get(id).set(hash(row.content.openProject.statusMap),row.content.openProject.statusMap);
   }
  }
 }
 const result={projects:[],blocked:[]};
 for(const row of rows){
  const id=Number(row.tracker_project_id);
  if(!row.tracker_project_id||row.state==='archived'||row.parent_archived||row.content.archived===true)continue;
  if(trackerProjectId!==undefined&&id!==trackerProjectId)continue;
  if(!repairAll&&(!row.scan_eligible||row.draining))continue;
  try{
   if(!Number.isSafeInteger(id)||id<1||owners.get(id)?.size!==1||(row.parent_project_id&&Number(row.effective)!==id)||require('./planning-setup.cjs').destination(row.content)!==id)throw Error('Project destination is inconsistent or has multiple owners');
   if(preferences.get(id)?.size>1)throw Error('Features have conflicting status maps for this destination. Reconcile the mappings first.');
   if(!registered.has(id)){
    const call=provided||require('./planning-setup.cjs').tracker({featureId:row.id});
    const catalogue=await collection(call,'/api/v3/statuses');
    await require('./project-types.cjs').catalogue(call,id);
    registered.set(id,await ensure(id,{call,request,preferred:preferences.get(id)?.values().next().value,catalogue}));
   }
   const mapping=registered.get(id);
   if(hash(row.content.openProject?.statusMap||null)!==hash(mapping)){
    const saved=await pool.query(`UPDATE pm_workspace.features p SET content=jsonb_set(content,'{openProject}',coalesce(content->'openProject','{}'::jsonb)||jsonb_build_object('id',$2::int,'statusMap',$3::jsonb)),version=version+1,updated_at=now()
     WHERE p.id=$1 AND EXISTS(SELECT 1 FROM pm_planning.project_modes m WHERE m.project_id=p.id AND m.tracker_project_id=$2)
     AND (nullif(content#>>'{openProject,id}','') IS NULL OR content#>>'{openProject,id}'=$2::text)
     AND (nullif(content#>>'{settings,openProjectId}','') IS NULL OR content#>>'{settings,openProjectId}'=$2::text)`,[row.id,id,JSON.stringify(mapping)]);
    if(saved.rowCount!==1)throw Error('Project binding changed while confirming grooming readiness');
   }
   if(row.scan_eligible&&!row.draining&&!result.projects.some(p=>p.project_id===id))
    result.projects.push({project_id:id,work_package_ids:(row.packages||[]).map(Number),ready:true});
  }catch(error){result.blocked.push({project_id:id,workspace_project_id:row.id,reason:error.message});}
 }
 if(trackerProjectId!==undefined&&!result.projects.length&&!result.blocked.length)result.blocked.push({project_id:trackerProjectId,reason:'Project is not enabled for incremental planning'});
 return result;
}
module.exports={defaults,resolve,runner,ensure,readyProjects};

'use strict';
const {collection}=require('./grooming-dependencies.cjs');
const link=(row,key)=>String(row._links?.[key]?.href?.split('/').pop()||'');
function taskContent(row){
 const raw=row.description?.raw||'',match=raw.match(/<!-- auto-pm:technical-task:([A-Za-z0-9+/=]+) -->/);
 let metadata={};
 if(match)try{metadata=JSON.parse(Buffer.from(match[1],'base64').toString('utf8'));}catch{}
 return {description:raw.replace(/<!--[\s\S]*?-->/g,'').replace(/^Auto-PM-Task:.*$/gm,'').trim(),
  taskKey:metadata.key||null,blockers:require('./task-blockers.cjs').meaningful(Array.isArray(metadata.blockers)?metadata.blockers:[])};
}
function projectTasks(inventory,activities,actions,projectId){
 return inventory.filter(row=>link(row,'project')===String(projectId)&&/^task$/i.test(row._links?.type?.title||'')).map(row=>{
  const related=activities.filter(a=>String(a.work_package_id)===String(row.id));
  const active=activities.some(a=>(String(a.work_package_id)===String(row.id)||link(row,'parent')&&String(a.story_id)===link(row,'parent'))&&['queued','running','submitted','applying'].includes(a.status));
  const action=actions.find(a=>related.some(r=>r.activity_id===a.activity_id)&&((a.status==='failed'&&a.can_retry&&a.failed_command_id)||(a.status==='open'&&a.kind==='retry'&&a.supported)));
  const failed=related.find(a=>a.status==='failed');
  return {...taskContent(row),type:'Task',revision:row.lockVersion,id:row.id,title:row.subject,status:row._links?.status?.title||'Unknown',parent:link(row,'parent'),active,
   failure:failed?.summary|| (row._links?.status?.title==='Failed'?'No execution failure details were recorded. Review this task in OpenProject.':null),
   retry:!active&&action?{action_id:action.id,expected_revision:action.revision,failed_command_id:action.status==='failed'?action.failed_command_id:null}:null};
 });
}
async function load(db,p,tracker,{workspaceOrigin}={}){
 const projectId=Number(require('./execution.cjs').openProjectId(p));
 const [inventory,activities,actions]=await Promise.all([
  collection(tracker,'/api/v3/projects/'+projectId+'/work_packages?filters='+encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}]))),
  db.query('SELECT activity_id,work_package_id,story_id,status,summary FROM pm_live.activities WHERE project_id=$1 ORDER BY updated_at DESC',[p.id]),
  require('./live-desk.cjs').actions(db,p.id)
 ]);
 const statuses=await collection(tracker,'/api/v3/statuses');
 const closed=new Set(statuses.filter(s=>s.isClosed).map(s=>String(s.id)));
 const root=require('./live-desk-links.cjs').publicRoot('work_item',workspaceOrigin);
 const tasks=projectTasks(inventory.filter(r=>!closed.has(link(r,'status'))||r._links?.status?.title==='Failed'),activities.rows,actions,projectId);
 return {tasks:await Promise.all(tasks.map(async task=>{
  let groomingFailure=null;
  if(!task.active&&['Failed','Needs Clarification'].includes(task.status)){
   try{groomingFailure=require('./grooming-failure.cjs').latest(await collection(tracker,'/api/v3/work_packages/'+task.id+'/activities'));}
   catch{groomingFailure={reason:'Grooming failure history is unavailable. Refresh status to retry.'};}
  }
  return {...task,groomingFailure,url:root?new URL('/work_packages/'+task.id+'/activity',root).href:null};
 }))};
}
module.exports={load,projectTasks,taskContent};

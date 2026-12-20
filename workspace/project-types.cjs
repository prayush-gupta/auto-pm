'use strict';
const names=Object.freeze({epic:'Epic',story:'User Story'});
function resolve(rows){
 const result={};
 for(const [role,name] of Object.entries(names)){
  const matches=rows.filter(row=>row.isActive!==false&&String(row.name).trim().toLowerCase()===name.toLowerCase());
  if(matches.length!==1||!Number.isSafeInteger(matches[0].id)||matches[0].id<1)throw Error('Enable exactly one '+name+' type on the bound OpenProject project');
  result[role]=matches[0].id;
 }
 return result;
}
async function catalogue(call,projectId){
 const rows=await require('./planning-v2/publication.cjs').collection(call,'/api/v3/projects/'+projectId+'/types');
 return resolve(rows);
}
function configured(rows,preferredMilestoneId){
 const roles=resolve(rows),tasks=rows.filter(t=>t.isActive!==false&&String(t.name).trim().toLowerCase()==='task'),native=rows.filter(t=>t.isActive!==false&&t.isMilestone===true);
 const milestone=native.find(t=>t.id===preferredMilestoneId)||(native.length===1?native[0]:null);
 if(tasks.length!==1||!milestone)return null;
 return {...roles,task:tasks[0].id,milestone:milestone.id};
}
async function ensureConfigured(call,projectId,{preferredMilestoneId}={}){
 if(!Number.isSafeInteger(projectId)||projectId<1)throw Error('Verified OpenProject project identity required');
 const collect=require('./planning-v2/publication.cjs').collection,path='/api/v3/projects/'+projectId+'/types';
 let rows=await collect(call,path),existing;
 try{existing=configured(rows,preferredMilestoneId);}catch{/* The permission-checked platform endpoint configures missing type roles. */}
 if(existing)return existing;
 const result=await call('POST','/api/v3/projects/'+projectId+'/autopm_configuration',{});
 if(result?._type!=='AutoPmProjectConfiguration'||result.schemaVersion!==1||result.projectId!==projectId||!['epic','story','task','milestone'].every(k=>Number.isSafeInteger(result.types?.[k])&&result.types[k]>0))throw Error('Platform OpenProject setup did not verify a native Milestone and required types; check the platform integration installation');
 rows=await collect(call,path);
 const verified=configured(rows,result.types.milestone);
 if(!verified||['epic','story','task','milestone'].some(k=>verified[k]!==result.types[k]))throw Error('Platform OpenProject type configuration failed verification');
 return verified;
}
async function ensureBinding(db,project,call){
 const destination=require('./planning-setup.cjs').destination(project.content);
 if(!destination)throw Error('Bind an OpenProject destination before automatic type setup');
 const types=await ensureConfigured(call||require('./planning-setup.cjs').tracker({featureId:project.id}),destination,{preferredMilestoneId:project.content.openProject?.types?.milestone});
 if(Object.entries(types).some(([key,id])=>project.content.openProject?.types?.[key]!==id)){
  const saved=await db.query(`UPDATE pm_workspace.features SET content=jsonb_set(content,'{openProject}',coalesce(content->'openProject','{}'::jsonb)||jsonb_build_object('id',$2::int,'types',coalesce(content#>'{openProject,types}','{}'::jsonb)||$3::jsonb)),version=version+1,updated_at=now()
   WHERE id=$1 AND coalesce(nullif(content#>>'{openProject,id}',''),nullif(content#>>'{settings,openProjectId}',''))=$2::text
   AND (nullif(content#>>'{openProject,id}','') IS NULL OR content#>>'{openProject,id}'=$2::text)
   AND (nullif(content#>>'{settings,openProjectId}','') IS NULL OR content#>>'{settings,openProjectId}'=$2::text) RETURNING id`,[project.id,destination,JSON.stringify(types)]);
  if(saved.rowCount!==1)throw Error('OpenProject destination changed during automatic type setup');
  project.content.openProject={...(project.content.openProject||{}),id:destination,types:{...(project.content.openProject?.types||{}),...types}};
 }
 return types;
}
async function binding(db,projectId,call){
 const {rows:[row]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId]);
 const content=row?.content||{},id=Number(content.openProject?.id||content.settings?.openProjectId);
 if(!Number.isSafeInteger(id)||id<1)throw Error('Bind an explicit OpenProject destination first');
 const previous=content.openProject?.types;
 if(previous&&['epic','story'].every(key=>Number.isSafeInteger(previous[key])&&previous[key]>0)&&previous.epic!==previous.story)return previous;
 const types=await catalogue(call||require('./planning-setup.cjs').tracker({featureId:projectId}),id);
 // Legacy bindings resolve read-only; explicit project setup persists the catalogue.
 return types;
}
module.exports={names,resolve,catalogue,configured,ensureConfigured,ensureBinding,binding};

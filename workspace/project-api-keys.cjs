'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const {secretStore}=require('./iam/secrets.cjs');
const {baseUrl}=require('./compatible-endpoint.cjs');
const upload=require('./api-key-upload.cjs');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const columns="id,label,base_url,last_four,updated_at,configuration_revision,(sealed IS NOT NULL AND deleted_at IS NULL) AS configured,CASE WHEN project IS NULL AND parent_project_id IS NULL THEN 'platform' ELSE 'project' END AS scope";
function metadata(row){
 return Object.fromEntries(['id','label','base_url','last_four','updated_at','configuration_revision','configured','scope'].map(key=>[key,row[key]]));
}
function masterStore(env=process.env){
 const file=env.AUTO_PM_API_KEYS_MASTER_KEY_FILE;
 if(!file)throw Error('Project API key storage is not configured.');
 try{
  const raw=fs.readFileSync(file,'utf8').trim();
  if(!/^[a-f0-9]{64}$/i.test(raw))throw Error();
  return secretStore(Buffer.from(raw,'hex'));
 }catch{throw Error('Project API key master key is unavailable or invalid.');}
}
function context(project,id){return project===null?'auto-pm:platform-api-key:v1:'+id:'auto-pm:project-api-key:v1:'+project+':'+id;}
function openKey(store,row,id){
 const owner=row.legacy_aad_feature_id??row.parent_project_id??row.project;
 return store.open(row.sealed,context(owner,id));
}
function createStore({secrets=masterStore,parent=false}={}){
 const owner=parent?'parent_project_id':'project';
 const match=parent?'parent_project_id=$1::uuid':'parent_project_id IS NULL AND project IS NOT DISTINCT FROM $1::uuid';
 async function list(db,project){return (await db.query(`SELECT ${columns} FROM pm_workspace.project_api_keys WHERE managed_tool IS NULL AND (${match}${parent?'':` OR ($1::uuid IS NOT NULL AND project IS NULL AND (parent_project_id IS NULL OR parent_project_id=(SELECT parent_project_id FROM pm_workspace.features WHERE id=$1)))`}) AND deleted_at IS NULL ORDER BY label,id`,[project])).rows.map(metadata);}
 async function affected(db,project,id){
  if(typeof id!=='string'||!uuid.test(id))throw Error('Invalid project key ID.');
  if(project===null&&process.env.AUTO_PM_IAM_MODE==='enforce')return (await db.query('SELECT agent FROM iam.platform_key_affected($1::uuid)',[id])).rows.map(row=>row.agent);
  if(parent&&!(await db.query('SELECT id FROM pm_workspace.project_api_keys WHERE parent_project_id=$1 AND id=$2 AND deleted_at IS NULL',[project,id])).rows.length)throw Error('Project key is missing.');
  const rows=(await db.query(`SELECT id,name,content FROM pm_workspace.features WHERE ($1::uuid IS NULL OR ${parent?'parent_project_id':'id'}=$1)`,[project])).rows;
  return rows.flatMap(row=>{
   const settings=row.content?.settings||{},roles=Object.entries(settings.agentModels||{}).filter(([,binding])=>binding?.key_id===id).map(([agent])=>agent);
   if(settings.modelDefaults?.chatKeyId===id)roles.unshift('Default chat');
   return roles.map(role=>parent||project===null?(row.name||row.id)+' / '+role:role);
  });
 }
 async function save(db,project,input){
  const id=input.id??crypto.randomUUID();
  if(typeof id!=='string'||!uuid.test(id))throw Error('Invalid project key ID.');
  const label=typeof input.label==='string'?input.label.trim():'';
  if(!label||label.length>100||/[\x00-\x1f\x7f]/.test(label))throw Error('Enter a label of 1–100 characters.');
  const endpoint=baseUrl(input.base_url);
  if(input.key!==undefined&&input.upload!==undefined)throw Error('Paste a key or upload a file, not both.');
  const key=input.upload!==undefined?upload.select(input.upload):input.key;
  if(key!==undefined&&(typeof key!=='string'||!key||Buffer.byteLength(key)>8192||/[\x00-\x1f\x7f]/.test(key)))throw Error('Enter a non-empty API key without control characters (maximum 8 KiB).');
  if(!input.id&&key===undefined)throw Error('Enter an API key.');
  const sealed=key===undefined?null:secrets().seal(key,context(project,id));
  // Stable ID and revision survive credential replacement. No secret RETURNING.
  const result=input.id?await db.query(`UPDATE pm_workspace.project_api_keys SET label=$3,base_url=$4,
   legacy_aad_feature_id=CASE WHEN $5::text IS NULL THEN legacy_aad_feature_id END,
   sealed=coalesce($5,sealed),last_four=coalesce($6,last_four),updated_at=clock_timestamp(),
   configuration_revision=configuration_revision+CASE WHEN base_url<>$4 THEN 1 ELSE 0 END
   WHERE ${match} AND id=$2 AND deleted_at IS NULL AND managed_tool IS NULL RETURNING ${columns}`,
  [project,id,label,endpoint,sealed,key===undefined?null:key.slice(-4)]):await db.query(`INSERT INTO pm_workspace.project_api_keys
   (${owner},id,label,base_url,sealed,last_four) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${columns}`,
  [project,id,label,endpoint,sealed,key.slice(-4)]);
  if(!result.rows[0])throw Error('Project key is missing.');
  return metadata(result.rows[0]);
 }
 async function remove(db,project,id){
  if(typeof id!=='string'||!uuid.test(id))throw Error('Invalid project key ID.');
  const result=await db.query(`UPDATE pm_workspace.project_api_keys SET sealed=NULL,legacy_aad_feature_id=NULL,last_four='',deleted_at=clock_timestamp(),updated_at=clock_timestamp()
   WHERE ${match} AND id=$2 AND deleted_at IS NULL AND managed_tool IS NULL RETURNING id`,[project,id]);
  if(!result.rows[0])throw Error('Project key is missing.');
  return {deleted:true,id};
 }
 return {list,affected,save,remove};
}
module.exports={openKey,createStore,masterStore,context};

'use strict';
// Offline cutover only. No server startup hook and no credential fallback.
// Run after 072/073 with the installation's trusted endpoints and key store.
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {baseUrl}=require('./integrations/core/transport.cjs');
const {createManager}=require('./integrations/core/manager.cjs');
const {credentialStore}=require('./integrations/index.cjs');
const services=['tracking.openproject','docs.outline'];
function mounted(env,provider){
 const op=provider===services[0];
 const file=op?env.OPENPROJECT_BINDING_TOKEN_FILE||'/run/binding/api':env.OUTLINE_PUBLICATION_TOKEN_FILE;
 const endpoint=op?env.OPENPROJECT_ADOPTION_URL||env.OPENPROJECT_URL:env.OUTLINE_PLANNING_URL;
 const token=fs.readFileSync(file,'utf8').trim();
 if(!token||/\s/.test(token))throw Error('Missing installation credential');
 return {endpoint:baseUrl(provider,endpoint),token};
}
async function check(provider,binding,resource,fetcher){
 // Only identity and metadata reads may retry. A denied credential never retries.
 return require('./grooming-recovery.cjs').safeRead(async()=>{
  try{return await readProvider(provider,binding,resource,fetcher);}
  catch(error){
   if(error.name==='TimeoutError')throw Object.assign(Error('Provider identity read timed out'),{code:'ETIMEDOUT'});
   throw error;
  }
 });
}
async function readProvider(provider,{endpoint,token},resource,fetcher){
 const op=provider===services[0];
 const path=op?(resource?'api/v3/projects/'+encodeURIComponent(resource):'api/v3/users/me'):
  (resource?'api/collections.info':'api/auth.info');
 const response=await fetcher(new URL(path,endpoint),{
  method:op?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(15000),
  headers:{Authorization:op?'Basic '+Buffer.from('apikey:'+token).toString('base64'):'Bearer '+token,'Content-Type':'application/json'},
  body:op?undefined:JSON.stringify(resource?{id:resource}:{})
 });
 if(!response.ok){
  await response.body?.cancel();
  throw Object.assign(Error('Provider refused verification'),{code:provider+' HTTP '+response.status});
 }
 const value=await response.json();
 const id=op?value.id:resource?value.data?.id:value.data?.user?.id;
 if(!id||(resource&&String(resource)!==String(id))||(op&&resource&&value.active===false))
  throw Error('Provider identity or mapping mismatch');
}
async function migrate(pool,{apply=false,env=process.env,secrets=credentialStore(env),fetcher=fetch,source=mounted}={}){
 const db=await pool.connect(),stats={projects:0,features:0,inserted:0,retained:0,identities:0,destinations:0,committed:false};
 try{
  await db.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  await db.query("SET LOCAL lock_timeout='10s'");
  await db.query("SELECT pg_advisory_xact_lock(hashtext('auto-pm:mounted-project-services'))");
  const manager=createManager({pool:db,secrets});
  const orphan=await db.query('SELECT 1 FROM pm_workspace.features f LEFT JOIN pm_workspace.projects p ON f.parent_project_id=p.id AND p.workspace_id=f.workspace_id WHERE p.id IS NULL LIMIT 1');
  if(orphan.rowCount)throw Error('Feature ownership must be reconciled before import');
  const checked=new Set();
  const parents=(await db.query('SELECT id,tracker_project_id,archived_at FROM pm_workspace.projects ORDER BY id FOR UPDATE')).rows;
  for(const parent of parents){
   stats.projects++;
   const features=(await db.query(`SELECT f.id,f.content->'archived'='true'::jsonb AS archived,pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,p.tracker_project_id) AS tracker,
    coalesce(f.content#>>'{outlineCollection,id}',f.content#>>'{outline,collectionId}',f.content->>'outlineCollectionId') AS collection
    FROM pm_workspace.features f JOIN pm_workspace.projects p ON f.parent_project_id=p.id AND p.workspace_id=f.workspace_id
    WHERE p.id=$1 ORDER BY f.id`,[parent.id])).rows;
   stats.features+=features.length;
   const foundation=(await db.query("SELECT state#>>'{outline,collectionId}' AS collection FROM pm_workspace.project_foundations WHERE project_id=$1",[parent.id])).rows[0];
   for(const provider of services){
    const op=provider===services[0];
    const existing=await db.query('SELECT id FROM iam.integration_connections WHERE project_id=$1 AND provider_id=$2 FOR UPDATE',[parent.id,provider]);
    if(existing.rowCount)stats.retained++;
    else{
     const {endpoint,token}=source(env,provider);
     const id=randomUUID(),aad='integration:'+parent.id+':'+id+':'+provider;
     const sealed=secrets.seal({token},aad);
     await db.query(`INSERT INTO iam.integration_connections(id,project_id,provider_id,label,base_url,config,sealed,status)
      VALUES($1,$2,$3,$4,$5,$6,$7,'configured')`,
      [id,parent.id,provider,op?'OpenProject':'Outline',endpoint,{projectResources:{}},sealed]);
     stats.inserted++;
    }
    const verify=async(scope,resource,archived)=>{
     const probe=async binding=>{
     if(!checked.has(binding.connectionId)){
      await check(provider,binding,null,fetcher);stats.identities++;checked.add(binding.connectionId);
     }
     if(resource){await check(provider,binding,resource,fetcher);stats.destinations++;}
     };
     if(!archived)return manager.withProjectService(scope,provider,probe);
     // Archived owners stay inaccessible to runtime clients. Verify the sealed
     // credential offline without changing the project's lifecycle.
     const rows=(await db.query(`SELECT c.id,c.base_url,c.sealed,c.status FROM iam.integration_connections c
      WHERE c.project_id=$1 AND c.provider_id=$2 AND c.config ? 'projectResources'
       AND (NOT EXISTS(SELECT 1 FROM iam.integration_bindings b JOIN iam.integration_connections d ON b.connection_id=d.id
         WHERE b.project_id=$1 AND b.feature_id=$3 AND d.provider_id=$2)
        OR EXISTS(SELECT 1 FROM iam.integration_bindings b WHERE b.connection_id=c.id AND b.feature_id=$3))`,
      [parent.id,provider,scope.featureId||null])).rows;
     if(rows.length!==1||!['configured','verified'].includes(rows[0].status))throw Error('Review archived connections');
     const row=rows[0],{token}=secrets.open(row.sealed,'integration:'+parent.id+':'+row.id+':'+provider);
     return probe({connectionId:row.id,endpoint:row.base_url,token});
    };
    await verify({parentId:parent.id},op?parent.tracker_project_id:foundation?.collection,parent.archived_at);
    for(const f of features)await verify({featureId:f.id},op?f.tracker:f.collection,parent.archived_at||f.archived);
   }
  }
  await db.query(apply?'COMMIT':'ROLLBACK');stats.committed=apply;
  return stats;
 }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}
 finally{db.release();}
}
module.exports={migrate};
if(require.main===module){
 (async()=>{
  if(!process.env.IAM_CONTROL_DATABASE_URL||process.argv.length!==3||!['--dry-run','--apply'].includes(process.argv[2]))throw Error();
  const pool=new (require('pg').Pool)({connectionString:process.env.IAM_CONTROL_DATABASE_URL,max:1});
  try{console.log(JSON.stringify(await migrate(pool,{apply:process.argv[2]==='--apply'})));}
  finally{await pool.end();}
 })().catch(()=>{console.error('Credential migration failed. Check project ownership, existing connections, mounted credentials and mapped resource access.');process.exitCode=1;});
}

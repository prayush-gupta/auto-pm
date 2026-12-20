'use strict';
const {createStore}=require('./project-api-keys.cjs');
const {candidates}=require('./api-key-upload.cjs');
function createHandler({pool,store=createStore()}){
 async function authorize(project,identity,write){
  if(!identity?.allowed)return false;
  if(project===null&&!identity.admin)return false;
  const scope=require('./iam/context.cjs').storage.getStore();
  if(process.env.AUTO_PM_IAM_MODE==='enforce'){
   if(!scope?.context||scope.context.actorId!==identity.userId)return false;
   if(project===null?scope.request?.operation!=='integrations.manage':scope.request?.scope?.projectId!==project)return false;
   const state=await require('./iam/transaction.cjs').snapshot(pool,scope.context.actorId,scope.context.sessionId);
   if(!require('./iam/policy.cjs').evaluate(state,{...scope.request,operation:project===null?'integrations.manage':write?'project.configure':'content.view'}).allowed)return false;
  }else if(write&&!identity.admin)return false;
  return project===null||!!(await pool.query('SELECT id FROM pm_workspace.features WHERE id=$1',[project])).rows[0];
 }
 return async function handle({req,res,project,body,identity,json}){
  const write=req.method==='POST';
  if(!['GET','POST'].includes(req.method))return json(res,405,{error:'GET or POST required.'});
  if(write&&project!==null)return json(res,403,{error:'Manage credentials in the parent project.'});
  if(!await authorize(project,identity,write))return json(res,403,{error:'Project settings permission required.'});
  res.setHeader('Cache-Control','no-store');
  try{
   if(!write){
    const keys=await store.list(pool,project);
    return json(res,200,{keys:project===null?keys:keys.map(({id,label,scope,configured})=>({id,label,scope,configured}))});
   }
   if(body.action==='parse')return json(res,200,{candidates:candidates(body.text,body.kind).map(({name},index)=>({name,index}))});
   if(body.action==='affected')return json(res,200,{agents:await store.affected(pool,project,body.id)});
   if(!['save','delete'].includes(body.action))return json(res,400,{error:'Unknown key action.'});
   const db=await pool.connect();let result;
   try{
    await db.query('BEGIN');
    // Serialize key mutations and assignment changes for a reliable delete warning.
    if(project===null){
     await db.query("SELECT pg_advisory_xact_lock(hashtext('autopm.platform-api-keys'))");
    }else if(!(await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[project])).rows[0])throw Error('Project unavailable.');
    if(body.action==='delete'){
     const agents=await store.affected(db,project,body.id);
     if(!Array.isArray(body.confirmedAgents)||JSON.stringify([...body.confirmedAgents].sort())!==JSON.stringify([...agents].sort())){
      await db.query('ROLLBACK');return json(res,409,{error:'Confirm deletion for the current affected agents.',agents});
     }
     result=await store.remove(db,project,body.id);
    }else result=await store.save(db,project,body);
    if(project===null)await db.query('INSERT INTO pm_workspace.platform_api_key_events(actor,action,key_id) VALUES($1,$2,$3)',[identity.login||identity.userId,body.action==='delete'?'deleted':'saved',result.id]);
    else await db.query("INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)",
     [project,identity.login||identity.userId,'Project API key '+(body.action==='delete'?'deleted':'saved'),{key_id:result.id}]);
    await db.query('COMMIT');
   }catch(error){await db.query('ROLLBACK');throw error;}finally{db.release();}
   return json(res,200,result);
  }catch(error){
   // Database errors can contain bind parameters; never forward them to clients.
   return json(res,error.code?503:400,{error:error.code?'Project API key storage is unavailable.':error.message});
  }
 };
}
module.exports={createHandler};

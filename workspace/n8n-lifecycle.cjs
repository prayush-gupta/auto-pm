const {randomUUID}=require('node:crypto');

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const execution=/^\d{1,24}$/;
const table='pm_workspace.lifecycle_operations';
const fieldList='id,kind,state,step_execution_id,result';

function executionUrl(editorUrl,workflowId,executionId){
 return new URL('/workflow/'+workflowId+'/executions/'+executionId,editorUrl).href;
}
function view(row,editorUrl,handlers){
 if(!row)return null;
 const result={operationId:row.id,state:row.state};
 if(row.step_execution_id)result.executionUrl=executionUrl(editorUrl,handlers[row.kind].workflowId,row.step_execution_id);
 if(row.state==='succeeded')result.result=row.result;
 if(row.state==='failed'&&row.result){
  result.code=row.result.code;
  result.error=row.result.error;
 }
 return result;
}

function createLifecycle(pool,{editorUrl,handlers}){
 async function reconcileInterrupted(){
  await pool.query(`UPDATE ${table} SET state='queued',owner_token=NULL,lease_until=NULL,
    execution_id=NULL,step_execution_id=NULL,step_position=0,
    result=jsonb_build_object('code','EXECUTION_LEASE_EXPIRED',
      'error','Worker lease expired. Resuming from saved checkpoints.')
    WHERE state='running' AND coalesce(lease_until,'-infinity'::timestamptz)<clock_timestamp() AND kind=ANY($1::text[])`,
  [Object.keys(handlers)]);
 }
 async function submit(project,actor,kind,key,input,db=pool){
  if(!handlers[kind]||typeof key!=='string'||!uuid.test(key))throw Error('Invalid lifecycle operation.');
  const initiator=require('./iam/context.cjs').storage.getStore()?.context?.actorId;
  if(initiator)input={...input,initiatingUserId:initiator};
  const {rows:[row]}=await db.query(`INSERT INTO ${table} AS existing(id,project,actor,kind,request_key,input)
    VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(project,actor,kind,request_key) DO UPDATE SET request_key=excluded.request_key
    WHERE existing.input=excluded.input RETURNING ${fieldList}`,
    [randomUUID(),project,actor,kind,key,input]);
  if(!row)throw Error('Operation key was already used with different inputs.');
  return view(row,editorUrl,handlers);
 }
 async function activeEpicStructure(project,actor,db=pool,input=null){
  await reconcileInterrupted();
  const {rows:[row]}=await db.query(`SELECT ${fieldList}, input=$3::jsonb AS same_input FROM ${table}
    WHERE project=$1 AND actor=$2 AND kind='classify-epics' AND input->>'structure'='true'
      AND state IN ('queued','running')
    ORDER BY started_at NULLS LAST,dispatch_after,id LIMIT 1`,[project,actor,input]);
  if(row&&input!==null&&!row.same_input)
   throw Object.assign(Error('Another Epic planning request is running. Wait for it to finish, then review the latest draft before retrying.'),
    {code:'EPIC_STRUCTURE_REQUEST_IN_PROGRESS'});
  return view(row,editorUrl,handlers);
 }
 async function activePlanning(project,actor){
  await reconcileInterrupted();
  const {rows}=await pool.query(`SELECT ${fieldList},input->>'structure' AS structure FROM ${table}
    WHERE project=$1 AND actor=$2 AND state IN ('queued','running')
      AND kind=ANY($3::text[])
    ORDER BY dispatch_after,id`,[project,actor,
   ['reconcile','classify-epics','deliver-epic','generate-story-plan','dispatch-approved-delivery']]);
  return rows.map(row=>({...view(row,editorUrl,handlers),
   name:row.kind==='classify-epics'&&row.structure==='true'?'preview-epic-structure':row.kind}));
 }
 async function activeDocumentationSync(project,db=pool){
  const {rows:[row]}=await db.query(`SELECT coalesce(started_at,dispatch_after) AS started_at FROM ${table}
   WHERE project=$1 AND kind='publish-document' AND input->>'action'='syncdocumentation' AND state IN ('queued','running')
   ORDER BY started_at LIMIT 1`,[project]);
  return row?{name:'syncdocumentation',startedAt:new Date(row.started_at).getTime()}:null;
 }
 async function submitEpicStructure(project,actor,key,input){
  const db=await pool.connect();
  try{
   await db.query('BEGIN');
   await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',['epic-structure:'+project,actor]);
   const operation=await activeEpicStructure(project,actor,db,input)??await submit(project,actor,'classify-epics',key,input,db);
   await db.query('COMMIT');
   return operation;
  }catch(error){
   await db.query('ROLLBACK');
   throw error;
  }finally{db.release();}
 }
 async function status(project,actor,id){
  await reconcileInterrupted();
  if(!uuid.test(id))return null;
  const {rows:[row]}=await pool.query(`SELECT ${fieldList} FROM ${table} WHERE id=$1 AND project=$2 AND actor=$3`,[id,project,actor]);
  return view(row,editorUrl,handlers);
 }
 async function claim(executionId){
  await reconcileInterrupted();
  const {rows:[row]}=await pool.query(`UPDATE ${table} SET state='running',execution_id=$1,started_at=clock_timestamp(),attempts=attempts+1,
    owner_token=gen_random_uuid(),generation=generation+1,heartbeat_at=clock_timestamp(),lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.n8n-lifecycle.lease.1","clock_timestamp()")}
    WHERE id=(SELECT id FROM ${table} WHERE state='queued' AND kind=ANY($2::text[]) AND NOT EXISTS(SELECT 1 FROM pm_workspace.execution_controls held WHERE held.project=pm_workspace.lifecycle_operations.project AND held.state IN ('paused','aborted'))
      ORDER BY dispatch_after,id FOR UPDATE SKIP LOCKED LIMIT 1)
    RETURNING id AS "operationId",kind`,[executionId,Object.keys(handlers)]);
  return row;
 }
 async function step(id,parentId,childId,kind,name,stepData){
  const handler=handlers[kind];
  const index=handler?.steps.indexOf(name)??-1;
  if(index<0||!execution.test(parentId||''))return null;
  const {rows:[row]}=await pool.query(`WITH started AS (
    UPDATE ${table} SET step_execution_id=$3,step_position=step_position+1
    WHERE id=$1 AND execution_id=$2 AND kind=$4 AND state='running' AND lease_until>clock_timestamp()
      AND step_position=$5 AND (step_execution_id=$3 OR step_execution_id IS NULL)
    RETURNING project,actor,input,owner_token,generation
   ), activity AS (
    INSERT INTO pm_workspace.events(project,actor,action,detail)
    SELECT project,actor,'Started n8n lifecycle operation',
      jsonb_build_object('operationId',$1::uuid,'workflowId',$6::text,'executionId',$3::text,'kind',$4::text,'executionUrl',$7::text)
    FROM started WHERE $5=0
   ) SELECT * FROM started`,[id,parentId,childId,kind,index,handler.workflowId,executionUrl(editorUrl,handler.workflowId,childId)]);
  if(!row)return null;
  let heartbeatError;
  const heartbeat=setInterval(()=>{pool.query(`UPDATE ${table} SET heartbeat_at=clock_timestamp(),lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.n8n-lifecycle.lease.2","clock_timestamp()")}
    WHERE id=$1 AND execution_id=$2 AND owner_token=$3 AND generation=$4 AND state='running' AND lease_until>clock_timestamp()`,
    [id,parentId,row.owner_token,row.generation]).then(result=>{if(result.rowCount!==1)throw require('./planning-v2/workflow-contract.cjs').lost();}).catch(error=>{heartbeatError=error;});},20000);
  heartbeat.unref();
  let result;
  const record=decision=>require('./iam/runtime.cjs').automated({actorId:row.input?.initiatingUserId,projectId:row.project,resource:id,operation:'workflow.'+kind+'.'+name,decision});
  try{
   await record('started');
   if(name!==handler.steps.at(-1)){
    const prepared=await require('./project-control.cjs').run(row.project,()=>handler.prepare?.(row.project,row.input),{admitted:true});
    return {outcome:'ready',...prepared};
   }
   const assertActive=async db=>{
    if(heartbeatError)throw heartbeatError;
    const active=await db.query(`SELECT 1 FROM ${table} WHERE id=$1 AND execution_id=$2
      AND step_execution_id=$3 AND state='running' AND owner_token=$4 AND generation=$5 AND lease_until>clock_timestamp() FOR UPDATE`,[id,parentId,childId,row.owner_token,row.generation]);
    if(!active.rowCount)throw require('./planning-v2/workflow-contract.cjs').lost();
   };
   result=await require('./project-control.cjs').run(row.project,()=>handler.run(row.project,row.actor,id,row.input,stepData,assertActive),{admitted:true});
  }catch(error){
   await record('failed');
   await pool.query(`WITH failed AS (
     UPDATE ${table} SET state='failed',result=$4
     WHERE id=$1 AND execution_id=$2 AND step_execution_id=$3 AND state='running' AND owner_token=$5 AND generation=$6 AND lease_until>clock_timestamp()
     RETURNING project,actor,input,result
    ) INSERT INTO pm_workspace.events(project,actor,action,detail)
    SELECT project,actor,'Foundation step failed',jsonb_build_object('operationId',$1::uuid,
      'runId',input->>'runId','stage',input->>'stage','error',result->>'error','code',result->>'code')
    FROM failed WHERE input ? 'runId'`,
   [id,parentId,childId,{code:error.code,error:String(error.message||'The lifecycle operation failed.').slice(0,2000)},row.owner_token,row.generation]);
   throw error;
  }finally{clearInterval(heartbeat);}
  const saved=await pool.query(`UPDATE ${table} SET state='succeeded',result=$4
    WHERE id=$1 AND execution_id=$2 AND step_execution_id=$3 AND state='running' AND owner_token=$5 AND generation=$6 AND lease_until>clock_timestamp()`,[id,parentId,childId,result,row.owner_token,row.generation]);
  if(!saved.rowCount)return null;
  await record('succeeded');
  const items=result?.findings??result?.proposals??(Array.isArray(result)?result:null);
  return {outcome:'succeeded',count:items?.length,...handler.summarize?.(result)};
 }
 async function settle(id,executionId,outcome){
  if(outcome==='failed')await pool.query(`WITH failed AS (
    UPDATE ${table} SET state='failed',result=coalesce(result,'{}'::jsonb)||jsonb_build_object(
     'code','WORKFLOW_FAILED','error','The workflow ended before the step returned a result. Inspect the worker execution log before retrying.')
    WHERE id=$1 AND execution_id=$2 AND state='running' RETURNING project,actor,input,result
   ) INSERT INTO pm_workspace.events(project,actor,action,detail)
   SELECT project,actor,'Foundation step failed',jsonb_build_object('operationId',$1::uuid,
    'runId',input->>'runId','stage',input->>'stage','error',result->>'error','code',result->>'code')
   FROM failed WHERE input ? 'runId'`,[id,executionId]);
  return {ok:true};
 }
 return {submit,submitEpicStructure,activeEpicStructure,activePlanning,activeDocumentationSync,status,claim,step,settle};
}
function log(error){console.error('n8n lifecycle dispatch failed',error.code||error.name)}
module.exports={createLifecycle,uuid,execution,log};

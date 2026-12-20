'use strict';
const {transaction}=require('./transaction.cjs');
const {authorizeTool}=require('./gateway.cjs');
const {hash,append}=require('./audit.cjs');

// All registered handlers perform database work on db only. External operations
// must enqueue an outbox record here, never perform network effects before COMMIT.
function createDispatcher({pool,resolveKey,loadAuthority,resolveResource,operations,audit=append,freshOperations=['content.view','execution.output','execution.summary','reviews.view','review.history','audit.view','audit.project.view']}) {
 if(!pool||![resolveKey,loadAuthority,resolveResource,audit].every(f=>typeof f==='function'))throw Error('Dispatch authority required');
 const fresh=new Set(freshOperations);
 const registry=new Map(Object.entries(operations||{}));
 if([...registry.values()].some(f=>typeof f!=='function'))throw Error('Invalid dispatch handler');
 return async function dispatch({token,operation,resourceId,input,idempotencyKey,correlationId}) {
  if(!registry.has(operation))throw Error('Unsupported dispatch operation');
  if(typeof idempotencyKey!=='string'||!/^[-A-Za-z0-9_:]{16,200}$/.test(idempotencyKey))throw Error('Idempotency key required');
  const digest=hash({operation,resourceId,input:input??null});
  return transaction(pool,async db=>{
   // Same order as membership/lifecycle changes; serializes permission decisions
   // with revocation and prevents a queued retry from reviving cancelled work.
   await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
   let executionLocked=false;
   const authorized=await authorizeTool({token,operation,resourceId,resolveKey,
    loadAuthority:async claims=>{
     await db.query('SELECT id FROM iam.execution_authorizations WHERE id=$1 FOR UPDATE',[claims.executionId]);
     executionLocked=true;
     return loadAuthority(db,claims);
    },resolveResource:args=>resolveResource(db,args)});
   if(!executionLocked)throw Error('Execution lock unavailable');
   const {claims,resource}=authorized;
   // Namespace receipts so callback retries cannot alias tool dispatch retries.
   const nonce='tool:'+idempotencyKey;
   const previous=(await db.query('SELECT request_hash,result FROM iam.callback_receipts WHERE execution_id=$1 AND nonce=$2',[claims.executionId,nonce])).rows[0];
   if(previous){if(previous.request_hash!==digest)throw Error('Conflicting operation replay');if(!fresh.has(operation))return previous.result;}
   await db.query(`SELECT set_config('iam.actor_id',$1,true),set_config('iam.workspace_id',$2,true),
    set_config('iam.project_id',$3,true),set_config('iam.execution_id',$4,true),
    set_config('iam.operation',$5,true),set_config('iam.resource_id',$6,true),
    set_config('iam.session_id',$7,true),set_config('iam.resource_kind',$8,true),set_config('iam.resource_version',$9,true)`,
    [claims.userId,claims.workspaceId,claims.projectId,claims.executionId,operation,resource.id,authorized.execution.sessionId||'',resource.kind||'',String(resource.version??'')]);
   const value=await registry.get(operation)({db,claims,resource,input,correlationId,execution:authorized.execution,operation});
   // A JSON round trip validates that receipt and caller see the same result.
   const result=JSON.parse(JSON.stringify({value:value??null,correlationId,operation,resourceId:resource.id}));
   await audit(db,{actorId:claims.userId,serviceId:claims.serviceId,workspaceId:claims.workspaceId,
    projectId:claims.projectId,operation,resource:resource.id,decision:'allowed',correlationId,payload:{status:'committed'}});
   // Read receipts carry metadata only; a retry must rerun current document
   // and output ACL checks rather than replay previously visible content.
   const retained=fresh.has(operation)?{...result,value:{status:'read_completed'}}:result;
   await db.query('INSERT INTO iam.callback_receipts(execution_id,nonce,request_hash,result) VALUES($1,$2,$3,$4) ON CONFLICT(execution_id,nonce) DO UPDATE SET result=excluded.result',[claims.executionId,nonce,digest,retained]);
   return result;
  });
 };
}
module.exports={createDispatcher};

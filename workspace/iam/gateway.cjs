'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {verify}=require('./tokens.cjs');
const {evaluate}=require('./policy.cjs');
const {transaction}=require('./transaction.cjs');
const {hash}=require('./audit.cjs');
function intersect(execution,claims,operation,resource) {
 if(execution.id!==claims.executionId||execution.userId!==claims.userId||execution.serviceId!==claims.serviceId||
 execution.workspaceId!==claims.workspaceId||execution.projectId!==claims.projectId||
 execution.authorizationVersion!==claims.authorizationVersion||execution.revoked||execution.serviceActive!==true)throw Error('Execution scope revoked or mismatched');
 for(const actions of [claims.actions,execution.actions,execution.agentActions,execution.projectActions,execution.integrationActions])if(!actions?.includes(operation))throw Error('Action exceeds execution authority');
 if(!claims.resources.includes(resource)||!execution.resources?.includes(resource))throw Error('Resource exceeds execution authority');
}
async function authorizeTool({token,operation,resource,resolveKey,loadAuthority,resourceId,resolveResource,audience='auto-pm:tool-gateway'}) {
 let current;
 const claims=await verify(token,{audience,resolveKey,authoritativeCheck:async claims=>{
  current=await loadAuthority(claims);return current?.valid===true;
 }});
 if(resolveResource){resource=await resolveResource({claims,operation,resourceId});if(!resource||resource.id!==resourceId)throw Error('Authoritative resource unavailable');}
 if(!resource||typeof resource.id!=='string')throw Error('Authoritative resource required');
 intersect(current.execution,claims,operation,resource.id);
 const decision=evaluate(current.snapshot,{operation,scope:{workspaceId:claims.workspaceId,projectId:claims.projectId},resource});
 if(!decision.allowed)throw Error('Current initiating identity denied');
 return {claims,decision,resource,execution:current.execution};
}
async function containedPath(root,relative) {
 if(typeof relative!=='string'||!relative||path.isAbsolute(relative)||relative.includes('\0')||relative.includes(':'))throw Error('Invalid scoped path');
 const base=await fs.realpath(root),candidate=await fs.realpath(path.resolve(base,relative));
 const rel=path.relative(base,candidate);
 if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw Error('Path outside project');
 return candidate;
}
function ragNamespace(execution,requested) {
 const namespace='workspace/'+execution.workspaceId+'/project/'+execution.projectId;
 if(requested!==undefined&&requested!==namespace)throw Error('Foreign retrieval namespace');
 return namespace;
}
async function callback(pool,{executionId,nonce,payload,validate,apply}) {
 if(typeof nonce!=='string'||nonce.length<16||nonce.length>200)throw Error('Invalid callback nonce');
 const requestHash=hash(payload);
 return transaction(pool,async db=>{
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
  await db.query('SELECT id FROM iam.execution_authorizations WHERE id=$1 FOR UPDATE',[executionId]);
  // Always authenticate retries too. No cached result grants access to a revoked caller.
  await validate(db,executionId);
  const prior=(await db.query('SELECT * FROM iam.callback_receipts WHERE execution_id=$1 AND nonce=$2',[executionId,nonce])).rows[0];
  if(prior) {if(prior.request_hash!==requestHash)throw Error('Conflicting callback replay');return prior.result;}
  // apply must perform transactional DB operations only; external side effects use an outbox.
  const result=await apply(db,payload);
  await db.query('INSERT INTO iam.callback_receipts(execution_id,nonce,request_hash,result) VALUES($1,$2,$3,$4)',[executionId,nonce,requestHash,result]);
  return result;
 });
}
module.exports={intersect,authorizeTool,containedPath,ragNamespace,callback};

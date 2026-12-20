'use strict';
const {transaction}=require('./transaction.cjs');
const {issue,verify,AUDIENCES}=require('./tokens.cjs');
async function renew(pool,{token,audience,resolveKey,loadAuthority,privateKey,kid,audit}) {
 if(!AUDIENCES.includes(audience)||typeof audit!=='function')throw Error('Invalid renewal configuration');
 const claims=await verify(token,{audience,resolveKey,authoritativeCheck:async c=>(await loadAuthority(null,c))?.valid===true});
 const outcome=await transaction(pool,async db=>{
  await db.query('SELECT id FROM iam.execution_authorizations WHERE id=$1 FOR UPDATE',[claims.executionId]);
  const counts=(await db.query(`SELECT count(*)::int AS attempts,count(*) FILTER(WHERE succeeded)::int AS successes
   FROM iam.token_renewals WHERE execution_id=$1 AND audience=$2 AND at>now()-interval '1 minute'`,[claims.executionId,audience])).rows[0];
  if(counts.attempts>=10||counts.successes>=2)return {error:'Renewal rate limit'};
  const attempt=(await db.query('INSERT INTO iam.token_renewals(execution_id,audience) VALUES($1,$2) RETURNING id',[claims.executionId,audience])).rows[0];
  const current=await loadAuthority(db,claims);
  if(current?.valid!==true)return {error:'Renewal authority unavailable'};
  if(claims.exp-Math.floor(Date.now()/1000)>60)return {error:'Renew only within final 60 seconds'};
  const execution=current.execution;
  if(execution.id!==claims.executionId||execution.authorizationVersion!==claims.authorizationVersion||execution.userId!==claims.userId||execution.serviceId!==claims.serviceId||execution.workspaceId!==claims.workspaceId||execution.projectId!==claims.projectId)return {error:'Renewal scope changed'};
  const next=issue({privateKey,kid,audience,execution:{executionId:execution.id,userId:execution.userId,serviceId:execution.serviceId,
   workspaceId:execution.workspaceId,projectId:execution.projectId,authorizationVersion:execution.authorizationVersion,
   actions:claims.actions.filter(a=>execution.actions.includes(a)),resources:claims.resources.filter(r=>execution.resources.includes(r))}});
  await db.query('UPDATE iam.token_renewals SET succeeded=true WHERE id=$1',[attempt.id]);
  await audit(db,{actorId:claims.userId,serviceId:claims.serviceId,workspaceId:claims.workspaceId,projectId:claims.projectId,
   operation:'execution.token.renew',resource:claims.executionId,decision:'allowed',correlationId:claims.jti,payload:{status:'renewed'}});
  return {token:next};
 });
 if(outcome.error)throw Error(outcome.error);return outcome.token;
}
module.exports={renew};

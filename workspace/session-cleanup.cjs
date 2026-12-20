'use strict';
const {createHash,randomBytes,randomUUID}=require('node:crypto');
const previews=new Map();
const {transaction}=require('./iam/transaction.cjs');

// Fixed SQL only. No host operations, project selection or caller-supplied IDs.
const managedScope = `user_id=$1 AND expires_at < now() - interval '7 days'
 AND NOT EXISTS (SELECT 1 FROM iam.execution_authorizations a WHERE a.session_id=s.id)`;
const legacyScope = "login=$1 AND expires < now() - interval '7 days'";
async function cleanup({pool,identity,managed,method,body,reply,audit}) {
 const owner=managed?identity.userId:identity.login;
 if(!identity.allowed||!identity.admin||!owner)return reply(403,{error:'Administrator sign-in required.'});
 if(method!=='POST')return reply(405,{error:'Use POST.'});
 const {action,preview:token,consent}=body||{};
 const listing=['preview','archived'].includes(action);
 const archived=['archived','restore','purge'].includes(action);
 if(!body||(!listing&&!['archive','restore','purge'].includes(action))||
    Object.keys(body).sort().join()!==(listing?'action':action==='purge'?'action,consent,preview':'action,preview')||
    (action==='purge'&&consent!=='DELETE')||
    (!listing&&(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))))
  return reply(400,{error:'Invalid cleanup request.'});
 const [table,key,expiry,type]=managed?['iam.sessions s','id','expires_at','uuid']:['pm_workspace.sessions','key','expires','text'];
 const scope=(managed?managedScope:legacyScope)+' AND cleanup_archived_at IS '+(archived?'NOT NULL':'NULL');
 let result;
 try{
  result=await transaction(pool,async db=>{
   await db.query("SET LOCAL lock_timeout='1s'");
   await db.query("SET LOCAL statement_timeout='5s'");
   const {rows}=await db.query(`SELECT ${key} AS ref,cleanup_archived_at::text AS stamp,xmin::text AS version FROM ${table}
    WHERE ${scope} ORDER BY ${expiry},${key} LIMIT 500${listing?'':' FOR UPDATE'}`,[owner]);
   const digest=createHash('sha256').update(JSON.stringify([managed,owner,archived,rows])).digest('hex');
   const now=performance.now();
   for(const [id,plan] of previews)if(plan.until<=now)previews.delete(id);
   if(listing){
    const archivedBatch=archived?rows:(await db.query(`SELECT 1 FROM ${table}
     WHERE ${managed?managedScope:legacyScope} AND cleanup_archived_at IS NOT NULL LIMIT 500`,[owner])).rows;
    const preview=randomBytes(32).toString('hex');
    if(previews.size>=128)previews.delete(previews.keys().next().value);
    previews.set(preview,{digest,pool,until:now+300000});
    return {count:rows.length,archiveCount:archivedBatch.length,preview};
   }
   const plan=previews.get(token);
   if(!rows.length||plan?.digest!==digest||plan.pool!==pool)return null;
   previews.delete(token);
   const mutation=action==='purge'?`DELETE FROM ${table}`:
    `UPDATE ${table} SET cleanup_archived_at=${archived?'NULL':'now()'}`;
   const changed=await db.query(`${mutation} WHERE ${scope} AND ${key}=ANY($2::${type}[])`,[owner,rows.map(row=>row.ref)]);
   if(changed.rowCount!==rows.length)throw Error('Session set changed');
   if(audit)await audit(db,action);
   else if(!managed)await db.query(`INSERT INTO pm_workspace.session_cleanup_receipts
    (operation_id,actor,action,affected) VALUES ($1,$2,$3,$4)`,[randomUUID(),owner,action,changed.rowCount]);
   else throw Error('Managed audit required');
   return {changed:changed.rowCount};
  });
 }catch{
  return reply(503,{error:'Cleanup could not be verified. Preview again before retrying.'});
 }
 return result?reply(200,result):reply(409,{error:'The session list changed. Preview again.'});
}
module.exports={cleanup};

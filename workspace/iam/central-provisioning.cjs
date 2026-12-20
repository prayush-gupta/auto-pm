'use strict';
const audit=require('./audit.cjs');
async function enqueue(db,{userId,actorId,correlationId,email,name}){
 if(email)for(const system of ['openproject','outline'])await db.query(`INSERT INTO iam.managed_accounts(system,external_id,user_id,managed,origin,desired,status)
 VALUES($1,$2::text,$2::uuid,true,'central-user',$3,'pending') ON CONFLICT(system,external_id) DO NOTHING`,[system,userId,JSON.stringify({email,name:name||email})]);
 const accounts=(await db.query("SELECT system,external_id FROM iam.managed_accounts WHERE user_id=$1 AND origin='central-user' AND managed AND NOT protected",[userId])).rows;
 for(const a of accounts){await db.query("UPDATE iam.managed_accounts SET status='pending' WHERE system=$1 AND external_id=$2",[a.system,a.external_id]);await db.query('INSERT INTO iam.provisioning_jobs(system,external_id,desired) VALUES($1,$2,$3)',[a.system,a.external_id,JSON.stringify({actorId,correlationId})]);}
}
async function run(db,job,account,adapter){
 // Enqueue authorization is checked by the existing admin/membership APIs. Jobs
 // execute current persisted assignments, never stale permissions or HTTP fields.
 const user=(await db.query('SELECT lifecycle,protected_recovery FROM pm_workspace.users WHERE identity_id=$1',[account.user_id])).rows[0];
 if(!user||user.protected_recovery||!account.managed||account.protected)throw Error('Protected native identity');
 if(!adapter?.accounts)throw Error('Native account manager unavailable');
 let observed=account.observed||{};
 const save=async value=>{observed={...observed,...value};await db.query('UPDATE iam.managed_accounts SET observed=$3 WHERE system=$1 AND external_id=$2',[account.system,account.external_id,JSON.stringify(observed)]);};
 const id=await adapter.accounts.ensure({userId:account.user_id,...account.desired,observed},save);
 const assignments=(await db.query('SELECT role,scope,workspace_id,project_id FROM iam.role_assignments WHERE user_id=$1 AND revoked_at IS NULL',[account.user_id])).rows;
 const result=await adapter.accounts.sync({nativeUserId:id,enabled:user.lifecycle==='active',assignments});
 await save(result);
 await db.query("UPDATE iam.managed_accounts SET status='verified',last_verified_at=now() WHERE system=$1 AND external_id=$2",[account.system,account.external_id]);
 await db.query("UPDATE iam.provisioning_jobs SET status='succeeded',attempts=attempts+1,error_code=NULL WHERE id=$1",[job.id]);
 await audit.append(db,{actorId:job.desired.actorId,operation:'provisioning.native',resource:account.user_id,decision:'succeeded',correlationId:job.desired.correlationId,payload:{system:job.system,status:'automated'}});
 return {id:job.id,status:'succeeded'};
}
module.exports={enqueue,run};

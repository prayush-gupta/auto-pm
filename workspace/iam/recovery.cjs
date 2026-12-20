'use strict';
const crypto=require('node:crypto'),{promisify}=require('node:util'),OTPAuth=require('otpauth');
const {transaction}=require('./transaction.cjs'),audit=require('./audit.cjs');
const derive=promisify(crypto.scrypt),digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const fingerprint=value=>String(value||'').replaceAll(':','').toLowerCase();
function tlsIdentity(socket){const fp=fingerprint(socket?.getPeerCertificate?.()?.fingerprint256);if(socket?.authorized!==true||!/^[a-f0-9]{64}$/.test(fp))throw Error('Verified recovery client certificate required');return fp;}
async function credentials({userId,password,totpSecret,certificateFingerprint,secrets}){
 if(typeof password!=='string'||password.length<20||!/^[a-f0-9]{64}$/.test(fingerprint(certificateFingerprint)))throw Error('Strong independent recovery credentials required');
 const salt=crypto.randomBytes(32).toString('hex'),hash=(await derive(password,salt,64)).toString('hex');
 const totp=new OTPAuth.TOTP({issuer:'Auto-PM Recovery',label:userId,secret:totpSecret});
 return {userId,salt,passwordHash:hash,sealedTotp:secrets.seal({secret:totp.secret.base32},userId),certificateFingerprint:fingerprint(certificateFingerprint)};
}
function createRecovery({pool,secrets,append=audit.append,now=Date.now}){
 return {
  async login({userId,password,otp,socket}){
   const fp=tlsIdentity(socket);
   if(typeof password!=='string'||password.length>1024||typeof otp!=='string')throw Error('Recovery authentication denied');
   const outcome=await transaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:recovery:'||$1,0))",[userId]);
    const row=(await db.query(`SELECT c.* FROM iam.recovery_credentials c JOIN pm_workspace.users u ON u.identity_id=c.user_id
     WHERE c.user_id=$1 AND c.enabled AND u.protected_recovery AND u.lifecycle='active' FOR UPDATE OF c`,[userId])).rows[0];
    const attempts=(await db.query("SELECT count(*)::int AS n FROM iam.recovery_attempts WHERE user_id=$1 AND at>now()-interval '5 minutes'",[userId])).rows[0].n;
    const hash=await derive(password,row?.salt||'autopm-unknown-recovery-account',64);
    let counter=null;
    if(row&&crypto.timingSafeEqual(hash,Buffer.from(row.password_hash,'hex'))&&row.certificate_fingerprint===fp&&attempts<5){
     const secret=secrets.open(row.sealed_totp,userId).secret,totp=new OTPAuth.TOTP({secret}),timestamp=now();
     const delta=totp.validate({token:otp,timestamp,window:1,afterCounter:row.last_counter===null?null:Number(row.last_counter)});
     if(delta!==null)counter=totp.counter({timestamp})+delta;
    }
    await db.query('INSERT INTO iam.recovery_attempts(user_id,succeeded) VALUES($1,$2)',[userId,counter!==null]);
    await append(db,{actorId:row?.user_id,operation:'recovery.login',decision:counter!==null?'allowed':'denied',correlationId:crypto.randomUUID(),payload:{status:counter!==null?'authenticated':'denied'}});
    await db.query("INSERT INTO iam.security_alerts(actor_id,kind) VALUES($1,'recovery_authentication_attempt')",[row?.user_id||null]);
    if(counter===null)return {denied:true};
    await db.query('UPDATE iam.recovery_credentials SET last_counter=$2 WHERE user_id=$1',[userId,counter]);
    const token=crypto.randomBytes(32).toString('hex');await db.query(`INSERT INTO iam.recovery_sessions(token_hash,user_id,certificate_fingerprint,expires_at) VALUES($1,$2,$3,${require("./../timeout-policy.cjs").sqlExpiry("workspace.iam.recovery.lease.1","now()")})`,[digest(token),userId,fp]);
    return {token,expiresIn:require('../timeout-policy.cjs').seconds('workspace.iam.recovery.lease.1')};
   });
   if(outcome.denied)throw Error('Recovery authentication denied');return outcome;
  },
  async maintain({token,socket,action}){
   const fp=tlsIdentity(socket);if(action!=='restrict-and-freeze')throw Error('Recovery is restricted to maintenance and rollback');
   return transaction(pool,async db=>{
    const row=(await db.query(`SELECT s.user_id FROM iam.recovery_sessions s JOIN iam.recovery_credentials c ON c.user_id=s.user_id
     JOIN pm_workspace.users u ON u.identity_id=s.user_id
     WHERE s.token_hash=$1 AND s.certificate_fingerprint=$2 AND s.expires_at>now() AND c.enabled AND u.protected_recovery AND u.lifecycle='active'`,[digest(token),fp])).rows[0];
    if(!row)throw Error('Recovery session unavailable');
    await db.query("UPDATE iam.control_state SET maintenance=true,provisioning_frozen=true,reconciliation_mode='observe' WHERE id=1");
    await db.query('UPDATE iam.execution_authorizations SET revoked_at=coalesce(revoked_at,now())');
    await db.query("SELECT pg_notify('iam_revocations','recovery-maintenance')");
    await append(db,{actorId:row.user_id,operation:'recovery.use',decision:'allowed',correlationId:crypto.randomUUID(),payload:{status:'restricted_maintenance'}});
    await db.query("INSERT INTO iam.security_alerts(actor_id,kind) VALUES($1,'recovery_maintenance')",[row.user_id]);
    return {maintenance:true,provisioningFrozen:true,reconciliationMode:'observe'};
   });
  }
 };
}
module.exports={credentials,createRecovery,tlsIdentity};

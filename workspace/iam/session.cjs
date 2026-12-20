'use strict';
const {digest}=require('../access.cjs');
function cookie(req) {return /(?:^|;\s*)__Host-autopm_iam=([a-f0-9]{64})(?:;|$)/.exec(req.headers?.cookie||'')?.[1]||/(?:^|;\s*)autopm_local=([a-f0-9]{64})(?:;|$)/.exec(req.headers?.cookie||'')?.[1]||'';}
async function resolve(pool,req) {
 const value=cookie(req);if(!value)return null;
 const session=(await pool.query(`SELECT s.id AS "sessionId",s.user_id AS "actorId" FROM iam.sessions s
 JOIN pm_workspace.users u ON u.identity_id=s.user_id WHERE s.cookie_hash=$1 AND s.expires_at>now()
 AND ($2::boolean=false OR s.authentication_method='local') AND s.revoked_at IS NULL AND (s.authentication_method<>'local' OR u.enabled) AND u.lifecycle='active' AND NOT u.protected_recovery`,[digest(value),process.env.IAM_AUTHENTICATION==='native'])).rows[0];
 return session||null;
}
async function refresh(db,previous,context,{verifyAccountSession,refreshTokens,secrets}) {
 if(!previous)return null;
 const row=(await db.query('SELECT * FROM iam.sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now() FOR UPDATE',[context.sessionId,context.actorId])).rows[0];
 if(!row)return null;
 try {
  let tokens=secrets.open(row.sealed_provider_tokens,row.cookie_hash);
  let renewed=false;
  async function renew(){
   if(!refreshTokens||!tokens.refreshToken)return false;
   const next=await refreshTokens(tokens);if(!next?.accessToken)return false;
   tokens=next;renewed=true;
   await db.query('UPDATE iam.sessions SET sealed_provider_tokens=$2 WHERE id=$1',[row.id,secrets.seal(tokens,row.cookie_hash)]);
   return true;
  }
  if(Number.isFinite(tokens.expiresAt)&&tokens.expiresAt<=Date.now()+30000)await renew();
  let result=await verifyAccountSession({issuer:row.issuer,subject:row.subject,sessionId:row.provider_session_ref,accessToken:tokens.accessToken});
  if(result?.valid!==true&&result?.enabled===true&&!renewed&&await renew()){
   result=await verifyAccountSession({issuer:row.issuer,subject:row.subject,sessionId:row.provider_session_ref,accessToken:tokens.accessToken});
  }
  if(result?.valid!==true||result.enabled!==true) {
   require('./transaction.cjs').retainRevocation({sessionId:row.id,issuer:row.issuer,subject:row.subject,disabled:result?.enabled===false});
   await db.query('UPDATE iam.sessions SET revoked_at=now() WHERE id=$1',[row.id]);return {...previous,valid:false,providerEnabled:false};
  }
  await db.query('UPDATE iam.sessions SET verified_at=now() WHERE id=$1',[row.id]);
  await db.query('UPDATE iam.provider_links SET verified_at=now(),mfa_enrolled=coalesce($3,mfa_enrolled) WHERE issuer=$1 AND subject=$2',[row.issuer,row.subject,result.mfaEnrolled??null]);
  return {...previous,providerAvailable:true,verifiedAt:Date.now()};
 } catch {return {...previous,providerAvailable:false};}
}
module.exports={cookie,resolve,refresh};

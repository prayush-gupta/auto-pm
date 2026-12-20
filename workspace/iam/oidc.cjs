'use strict';
const crypto=require('node:crypto');
const {transaction}=require('./transaction.cjs');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
async function createProvider({issuer,clientId,clientSecret,redirectUri,pool,secrets,verifyAccountSession,audit,mfaAcrValues=[],fetchImpl}) {
 const client=await import(require('node:url').pathToFileURL(require.resolve('openid-client')).href);
 const server=new URL(issuer),redirect=new URL(redirectUri);
 if(server.protocol!=='https:'||redirect.protocol!=='https:'||!clientId||!clientSecret||!secrets||typeof verifyAccountSession!=='function'||typeof audit!=='function')throw Error('Incomplete secure provider configuration');
 const config=await client.discovery(server,clientId,clientSecret,undefined,fetchImpl?{[client.customFetch]:fetchImpl}:undefined);
 if(config.serverMetadata().issuer!==issuer)throw Error('OIDC issuer mismatch');
 return {
  async begin({stepUp=false}={}) {
   const state=client.randomState(),nonce=client.randomNonce(),verifier=client.randomPKCECodeVerifier(),browser=crypto.randomBytes(32).toString('base64url');
   const sealed=secrets.seal({nonce,verifier},state);
   await pool.query("INSERT INTO iam.login_requests(state_hash,browser_hash,sealed,expires_at) VALUES($1,$2,$3,$4)",[digest(state),digest(browser),sealed,require('../timeout-policy.cjs').date('security.loginRequest')]);
   const params={redirect_uri:redirect.href,scope:'openid profile autopm_session'+(config.serverMetadata().scopes_supported?.includes('offline_access')?' offline_access':''),state,nonce,code_challenge:await client.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256'};
   if(stepUp){params.max_age='0';params.prompt='login';if(mfaAcrValues.length)params.acr_values=mfaAcrValues.join(' ');}
   const duration=require('../timeout-policy.cjs').seconds('security.loginRequest');
   return {url:client.buildAuthorizationUrl(config,params).href,browserCookie:'__Host-autopm_oidc='+browser+'; Secure; HttpOnly; SameSite=Lax; Path=/'+(duration===null?'':'; Max-Age='+Math.ceil(duration))};
  },
  async finish({callbackUrl,browserCookie,correlationId}) {
   const url=new URL(callbackUrl);
   if(url.origin!==redirect.origin||url.pathname!==redirect.pathname)throw Error('Unexpected OIDC callback');
   const state=url.searchParams.get('state');if(!state||!browserCookie)throw Object.assign(Error('Missing login binding'),{code:'IAM_LOGIN_EXPIRED'});
   const row=(await pool.query('DELETE FROM iam.login_requests WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now() RETURNING sealed',[digest(state),digest(browserCookie)])).rows[0];
   if(!row)throw Object.assign(Error('Login request expired, replayed or unbound'),{code:'IAM_LOGIN_EXPIRED'});
   const {nonce,verifier}=secrets.open(row.sealed,state);
   const tokens=await client.authorizationCodeGrant(config,url,{pkceCodeVerifier:verifier,expectedState:state,expectedNonce:nonce,idTokenExpected:true});
   const claims=tokens.claims();if(!claims?.sub||claims.iss!==issuer)throw Error('Missing immutable provider subject');
   // Adapter must verify provider account AND live provider session; introspection
   // alone is not claimed equivalent to provider login-session revocation.
   const verified=await verifyAccountSession({issuer,subject:claims.sub,sessionId:claims.autopm_session_uuid,accessToken:tokens.access_token});
   if(verified?.valid!==true||verified.enabled!==true||!verified.sessionRef)throw Error('Provider session not verified');
   const mfa=Array.isArray(claims.amr)&&claims.amr.includes('mfa') || mfaAcrValues.includes(claims.acr);
   const authenticatedAt=Number.isFinite(claims.auth_time)?new Date(claims.auth_time*1000):new Date(0);
   const cookie=crypto.randomBytes(32).toString('hex'),sealed=secrets.seal({accessToken:tokens.access_token,refreshToken:tokens.refresh_token,expiresAt:Date.now()+Number(tokens.expires_in||300)*1000},digest(cookie));
   return transaction(pool,async db=>{
    const user=(await db.query(`SELECT u.identity_id FROM iam.provider_links p JOIN pm_workspace.users u ON u.identity_id=p.user_id
     WHERE p.issuer=$1 AND p.subject=$2 AND p.enabled AND u.lifecycle='active' AND NOT u.protected_recovery FOR SHARE OF u`,[issuer,claims.sub])).rows[0];
    if(!user)throw Error('No explicitly linked active identity');
    const expiresAt=require('../timeout-policy.cjs').date('security.session');
    const session=(await db.query(`INSERT INTO iam.sessions(user_id,issuer,subject,provider_session_ref,cookie_hash,expires_at,authenticated_at,verified_at,mfa,sealed_provider_tokens)
     VALUES($1,$2,$3,$4,$5,$6,$7,now(),$8,$9) RETURNING id`,[user.identity_id,issuer,claims.sub,verified.sessionRef,digest(cookie),expiresAt,authenticatedAt,!!mfa,sealed])).rows[0];
    await db.query('UPDATE iam.provider_links SET verified_at=now(),normal_login_verified_at=now(),mfa_enrolled=$3 WHERE issuer=$1 AND subject=$2',[issuer,claims.sub,verified.mfaEnrolled===true||!!mfa]);
    await audit(db,{actorId:user.identity_id,operation:'authentication.login',decision:'allowed',correlationId,payload:{status:'verified'}});
    const duration=require('../timeout-policy.cjs').seconds('security.session');
    return {sessionId:session.id,userId:user.identity_id,cookie:'__Host-autopm_iam='+cookie+'; Secure; HttpOnly; SameSite=Lax; Path=/'+(duration===null?'':'; Max-Age='+Math.ceil(duration))};
   });
  },
  async refreshTokens(previous){
   if(!previous.refreshToken)return null;
   const tokens=await client.refreshTokenGrant(config,previous.refreshToken);
   const claims=tokens.claims();
   if(claims&&(claims.iss!==issuer||!claims.sub))throw Error('Invalid refreshed identity');
   return {accessToken:tokens.access_token,refreshToken:tokens.refresh_token||previous.refreshToken,expiresAt:Date.now()+Number(tokens.expires_in||300)*1000};
  },
  async introspect(accessToken) {return client.tokenIntrospection(config,accessToken);}
 };
}
module.exports={createProvider};

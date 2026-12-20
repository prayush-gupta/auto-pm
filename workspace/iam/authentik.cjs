'use strict';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function createAuthentik({baseUrl,issuer,apiToken,clientId,clientSecret,qualifiedVersion,fetch:transport=fetch}) {
 const base=new URL(baseUrl),authority=new URL(issuer);
 if(base.protocol!=='https:'||authority.protocol!=='https:'||base.origin!==authority.origin||!apiToken||!clientId||!clientSecret||qualifiedVersion!=='2026.8.7')throw Error('Qualified secure Authentik configuration required');
 async function call(method,route,body,{missing=false}={}) {
  const url=new URL(route,base);if(url.origin!==base.origin)throw Error('Foreign provider endpoint');
  const response=await transport(url,{method,redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.iam.authentik.request.1",4000),headers:{Authorization:'Bearer '+apiToken,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  if(missing&&response.status===404)return null;
  if(!response.ok)throw Object.assign(Error('Identity provider request unavailable'),{code:'PROVIDER_UNAVAILABLE',status:response.status});
  return response.status===204?null:response.json();
 }
 async function user(subject){
  if(!UUID.test(subject))throw Error('Immutable provider UUID subject required');
  const result=await call('GET','/api/v3/core/users/?uuid='+encodeURIComponent(subject));
  if(result.results?.length!==1||result.results[0].uuid!==subject)return null;
  return result.results[0];
 }
 return {
  async verifyAccountSession({issuer:actualIssuer,subject,sessionId,accessToken}) {
   if(actualIssuer!==issuer||!UUID.test(sessionId)||typeof accessToken!=='string'||!accessToken)return {valid:false,enabled:false};
   const account=await user(subject);if(!account||account.is_active!==true)return {valid:false,enabled:false};
   const response=await transport(new URL('/application/o/introspect/',base),{method:'POST',redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.iam.authentik.request.2",4000),
    headers:{Authorization:'Basic '+Buffer.from(clientId+':'+clientSecret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:accessToken})});
   if(!response.ok)throw Object.assign(Error('Provider introspection unavailable'),{code:'PROVIDER_UNAVAILABLE'});
   const claims=await response.json();
   if(claims.active!==true||claims.iss!==issuer||claims.sub!==subject||claims.autopm_session_uuid!==sessionId||!Number.isFinite(claims.exp)||claims.exp*1000<=Date.now())return {valid:false,enabled:true};
   const native=await call('GET','/api/v3/core/authenticated_sessions/'+sessionId+'/',undefined,{missing:true});
   const nativeUser=typeof native?.user==='object'?native.user.pk:native?.user;
   if(!native||nativeUser!==account.pk||+new Date(native.expires)<=Date.now()||!Number.isFinite(+new Date(native.expires)))return {valid:false,enabled:true};
   return {valid:true,enabled:true,sessionRef:sessionId,providerUserId:String(account.pk)};
  },
  async ensureAccount({userId,name,email}) {
   if(!UUID.test(userId)||!name)throw Error('Explicit managed identity required');
   const username='autopm-'+userId;
   const result=await call('GET','/api/v3/core/users/?username='+encodeURIComponent(username));
   const accounts=result.results;
   if(!Array.isArray(accounts)||accounts.length>1||result.next||result.pagination?.next)throw Error('Ambiguous provider identity');
   if(accounts.length){
    const account=accounts[0];
    if(account.username!==username||account.attributes?.auto_pm_managed!==true||account.attributes?.auto_pm_user_id!==userId||!UUID.test(account.uuid))throw Error('Provider ownership conflict');
    return {externalId:String(account.pk),subject:account.uuid,enabled:account.is_active===true};
   }
   return this.createAccount({userId,username,name,email});
  },
  async createAccount({userId,username,name,email}) {
   if(!UUID.test(userId)||!username||!name)throw Error('Explicit managed identity required');
   const created=await call('POST','/api/v3/core/users/',{username,name,...(email?{email}:{}),is_active:true,attributes:{auto_pm_managed:true,auto_pm_user_id:userId}});
   return {externalId:String(created.pk),subject:created.uuid,enabled:created.is_active===true};
  },
  async observe(subject){const account=await user(subject);return account?{externalId:String(account.pk),subject:account.uuid,enabled:account.is_active===true}:null;},
  async revokeSessions(subject) {
   const account=await user(subject);if(!account)throw Error('Unlinked provider identity');
   const response=await call('DELETE','/api/v3/core/authenticated_sessions/bulk_delete/?user_pks='+account.pk);return {revoked:Number(response?.deleted||0)};
  },
  async suspend(subject){const account=await user(subject);if(!account)throw Error('Unlinked provider identity');await call('PATCH','/api/v3/core/users/'+account.pk+'/',{is_active:false});
   await this.revokeSessions(subject);return {enabled:false};},
  async activate(subject){const account=await user(subject);if(!account)throw Error('Unlinked provider identity');await call('PATCH','/api/v3/core/users/'+account.pk+'/',{is_active:true});return {enabled:true};},
  // Routine reconciliation has no enable method. Independent provider disablement
  // can only be resolved by an explicitly reviewed lifecycle operation.
 };
}
module.exports={createAuthentik};

'use strict';
// API contract: https://www.openproject.org/docs/api/endpoints/memberships/
// Native bindings and role allowlists come from trusted reviewed configuration.
function createMembershipAdapter({baseUrl,apiToken,resolveBinding,authorizeMutation,observePrincipal,isolated=false,fetchImpl=fetch}) {
 const request=require('./native-http.cjs').transport({baseUrl,authorization:'Basic '+Buffer.from('apikey:'+apiToken).toString('base64'),isolated,fetchImpl});
 if(typeof apiToken!=='string'||!apiToken||typeof resolveBinding!=='function')throw Error('Integration configuration required');
 const id=value=>{const s=String(value);if(!/^[1-9][0-9]*$/.test(s))throw Error('Invalid native binding');return s;};
 async function binding(externalId){
  const b=await resolveBinding(externalId);
  if(!b||b.managed!==true||b.protected===true)throw Error('Managed unprotected binding required');
  return {...b,membershipId:id(b.membershipId),principalId:id(b.principalId),projectId:id(b.projectId),allowedRoleIds:(b.allowedRoleIds||[]).map(id)};
 }
 async function observeBound(b){
  const root=await request('/api/v3');if(root.coreVersion!=='17.9.7')throw Error('Unqualified integration version');
  const member=await request('/api/v3/memberships/'+b.membershipId);
  if(member._type!=='Membership'||String(member.id)!==b.membershipId||member._links?.principal?.href!=='/api/v3/users/'+b.principalId||member._links?.project?.href!=='/api/v3/projects/'+b.projectId)throw Error('Native membership scope mismatch');
  const user=await request('/api/v3/users/'+b.principalId);
  if(user._type!=='User'||String(user.id)!==b.principalId)throw Error('Native principal mismatch');
  let authority=user;
  // Installed17.9.7 omits admin for ordinary API callers. Absence cannot prove
  // non-admin authority: require a current trusted native observation instead.
  if(typeof user.admin!=='boolean'){
   if(typeof observePrincipal!=='function')throw Error('Current native global-privilege proof unavailable');
   authority=await observePrincipal(b.principalId);
   const age=Date.now()-authority?.verifiedAt;
   if(String(authority?.id)!==b.principalId||!Number.isFinite(age)||age<0||age>2000)throw Error('Stale native principal proof');
  }
  if(typeof authority.admin!=='boolean'||!['active','locked','invited','registered'].includes(authority.status))throw Error('Incomplete native user authority');
  const roles=member._links?.roles;
  if(!Array.isArray(roles)||!roles.length)throw Error('Incomplete native membership roles');
  const roleIds=roles.map(r=>{const match=/^\/api\/v3\/roles\/([1-9][0-9]*)$/.exec(r.href);if(!match)throw Error('Invalid native role');return match[1];}).sort();
  return {enabled:authority.status==='active',roleId:roleIds.length===1?roleIds[0]:roleIds,resourceId:b.projectId,globalPrivilege:authority.admin,excessPrivilege:authority.admin||roleIds.some(r=>!b.allowedRoleIds.includes(r))};
 }
 return {
  async supportsChanges(externalId,changes){const b=await binding(externalId);return Array.isArray(changes)&&changes.length===1&&changes[0].key==='roleId'&&b.allowedRoleIds.includes(String(changes[0].desired));},
  async observe(externalId){return observeBound(await binding(externalId));},
  async apply(externalId,changes){
   const b=await binding(externalId);
   if(!Array.isArray(changes)||changes.length!==1||changes[0].key!=='roleId'||!b.allowedRoleIds.includes(id(changes[0].desired)))throw Error('Only approved membership role changes supported');
   const observed=await observeBound(b);
   if(!observed.enabled||observed.globalPrivilege)throw Error('Independent native disablement or global privilege requires review');
   if(typeof authorizeMutation!=='function'||await authorizeMutation({externalId,binding:b,observed,changes})!==true)throw Error('Native mutation denied');
   await request('/api/v3/memberships/'+b.membershipId,'PATCH',{_links:{roles:[{href:'/api/v3/roles/'+id(changes[0].desired)}]},_meta:{sendNotifications:false}});
   const after=await observeBound(b);
   if(after.roleId!==String(changes[0].desired)||after.excessPrivilege)throw Error('Native correction not verified');
   return after;
  }
 };
}
module.exports={createMembershipAdapter};

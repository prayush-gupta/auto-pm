'use strict';
// Contract checked against installed Outline 1.13.0 users/auth routes/presenter.
function createAccountAdapter({baseUrl,apiToken,qualifiedVersion,resolveBinding,authorizeMutation,isolated=false,fetchImpl=fetch}){
 if(qualifiedVersion!=='1.13.0'||typeof apiToken!=='string'||!apiToken||typeof resolveBinding!=='function')throw Error('Qualified Outline configuration required');
 const request=require('./native-http.cjs').transport({baseUrl,authorization:'Bearer '+apiToken,isolated,fetchImpl});
 const uuid=value=>{if(typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))throw Error('Invalid Outline binding');return value;};
 const roles=['member','viewer','guest'];
 async function binding(externalId){const b=await resolveBinding(externalId);if(!b||b.managed!==true||b.protected===true)throw Error('Managed unprotected binding required');
  if(!Array.isArray(b.allowedRoleIds)||!b.allowedRoleIds.length||b.allowedRoleIds.some(r=>!roles.includes(r)))throw Error('Approved non-admin roles required');
  return {...b,userId:uuid(b.userId),teamId:uuid(b.teamId)};
 }
 async function observeBound(b){
  const auth=(await request('/api/auth.info','POST',{})).data;
  if(auth?.team?.id!==b.teamId)throw Error('Native team mismatch');
  const user=(await request('/api/users.info','POST',{id:b.userId})).data;
  if(user?.id!==b.userId||!['admin',...roles].includes(user.role)||typeof user.isSuspended!=='boolean'||user.deletedAt!==null)throw Error('Incomplete native user authority');
  return {enabled:!user.isSuspended,roleId:user.role,resourceId:b.teamId,globalPrivilege:user.role==='admin',excessPrivilege:!b.allowedRoleIds.includes(user.role)};
 }
 return {
  async supportsChanges(externalId,changes){const b=await binding(externalId);return Array.isArray(changes)&&changes.length===1&&(changes[0].key==='enabled'&&changes[0].desired===false||changes[0].key==='roleId'&&b.allowedRoleIds.includes(changes[0].desired));},
  async observe(externalId){return observeBound(await binding(externalId));},
  async apply(externalId,changes){
   const b=await binding(externalId);
   if(!Array.isArray(changes)||changes.length!==1)throw Error('One bounded native correction required');
   const change=changes[0];let endpoint,body={id:b.userId};
   if(change.key==='enabled'&&change.desired===false)endpoint='users.suspend';
   else if(change.key==='roleId'&&b.allowedRoleIds.includes(change.desired)){endpoint='users.update_role';body.role=change.desired;}
   else throw Error('Unsupported native correction');
   const before=await observeBound(b);
   if(before.globalPrivilege)throw Error('Native administrator requires independent review');
   if(!before.enabled){if(endpoint==='users.suspend')return before;throw Error('Independently disabled native account');}
   if(endpoint==='users.update_role'&&before.roleId===change.desired)return before;
   if(typeof authorizeMutation!=='function'||await authorizeMutation({externalId,binding:b,observed:before,changes})!==true)throw Error('Native mutation denied');
   await request('/api/'+endpoint,'POST',body);
   const after=await observeBound(b);
   if(endpoint==='users.suspend'?after.enabled:after.roleId!==change.desired)throw Error('Native correction not verified');
   return after;
  }
 };
}
module.exports={createAccountAdapter};

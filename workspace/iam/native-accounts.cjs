'use strict';
// Native provisioning uses the same bounded transport as the existing adapters.
// All role and destination IDs come from operator configuration, never HTTP input.
const {transport}=require('./native-http.cjs');
const {ROLES}=require('./policy.cjs');
function createAccountManager({system,baseUrl,apiToken,accountManagement:config,isolated=false,fetchImpl=fetch}){
 if(!['openproject','outline'].includes(system)||!config||typeof config.projects!=='object'||typeof config.roles!=='object')throw Error('Native account mappings required');
 const numeric=v=>{if(!/^[1-9][0-9]*$/.test(String(v)))throw Error('Invalid native ID');return String(v);};
 for(const role of ROLES){const mapping=config.roles[role];if(!mapping)throw Error('Map all six Auto-PM roles');if(system==='openproject'){if(!Array.isArray(mapping)||!mapping.length)throw Error('Native role IDs required');mapping.forEach(numeric);}else if(!['viewer','member'].includes(mapping.role)||!['read','read_write'].includes(mapping.permission))throw Error('Supported Outline role and collection permission required');}
 const request=transport({baseUrl,authorization:system==='openproject'?'Basic '+Buffer.from('apikey:'+apiToken).toString('base64'):'Bearer '+apiToken,isolated,fetchImpl});
 async function list(path,body){let rows=[],offset=0;for(let page=0;page<100;page++){
  const result=system==='openproject'?await request(path+(path.includes('?')?'&':'?')+'pageSize=100&offset='+(page+1)):await request(path,'POST',{...body,limit:100,offset});
  const batch=system==='openproject'?result._embedded?.elements:(path==='/api/collections.memberships'?result.data?.memberships:result.data);if(!Array.isArray(batch))throw Error('Incomplete native collection');rows.push(...batch);
  if(system==='openproject'?rows.length>=result.total:batch.length<100)return rows;offset+=100;
 }throw Error('Native collection exceeds bounded pagination');}
 function desired(assignments){const projects=new Map();for(const a of assignments){
  if(a.scope==='platform')continue;
  const destinations=a.scope==='project'?[a.project_id]:Object.keys(config.projects).filter(id=>config.projects[id].workspaceId===a.workspace_id);
  for(const id of destinations){const dest=config.projects[id];if(!dest)throw Error('Native project mapping missing');const key=system==='openproject'?numeric(dest.projectId):dest.collectionId;if(!key)throw Error('Native destination missing');
   const previous=projects.get(key);const mapped=system==='openproject'?config.roles[a.role]:config.roles[a.role].permission;projects.set(key,system==='openproject'?[...new Set([...(previous||[]),...mapped.map(numeric)])]:previous==='read_write'||mapped==='read_write'?'read_write':'read');
  }
 }return projects;}
 async function ensure({userId,email,name,observed},save){
  if(observed?.nativeUserId)return String(observed.nativeUserId);
  let account;
  if(system==='openproject'){
   const login='autopm-'+userId;const users=await list('/api/v3/users?filters='+encodeURIComponent(JSON.stringify([{login:{operator:'=',values:[login]}}])));
   if(users.length>1)throw Error('Ambiguous native identity');account=users[0];
   if(account&&(account.login!==login||account.email?.toLowerCase()!==email))throw Error('Native identity conflict');
   if(!account)account=await request('/api/v3/users','POST',{login,email,firstName:name,lastName:'Auto-PM',admin:false,status:'active',password:require('node:crypto').randomBytes(48).toString('base64url')});
  }else{
   // A reserved email and immutable marker permit recovery after a lost response.
   const marker='Auto-PM '+userId;
   const users=await list('/api/users.list',{emails:[email],filter:'all'});
   if(users.length>1)throw Error('Ambiguous native identity');account=users[0];
   if(account&&(account.name!==marker||account.email?.toLowerCase()!==email))throw Error('Native identity conflict');
   if(!account){const response=await request('/api/users.invite','POST',{invites:[{email,name:marker,role:'viewer'}],suppressEmail:true});account=response.data?.users?.[0];}
  }
  if(system==='outline'&&account?.id&&!account.isSuspended)await request('/api/users.suspend','POST',{id:account.id});
  if(system==='openproject'&&account?.id&&account.status!=='locked')await request('/api/v3/users/'+numeric(account.id)+'/lock','POST',{});
  if(!account?.id)throw Error('Native account creation not confirmed');
  const id=String(account.id);await save({nativeUserId:id});return id;
 }
 async function sync({nativeUserId,enabled,assignments}){
  const id=String(nativeUserId),targets=desired(assignments);
  if(system==='openproject'){
   const user=await request('/api/v3/users/'+numeric(id));if(user.admin!==false)throw Error('Managed native account must be non-admin');
   if(!enabled){if(user.status!=='locked')await request('/api/v3/users/'+id+'/lock','POST',{});return {nativeUserId:id,enabled:false,memberships:Object.fromEntries(targets)};}
   // Private projects prevent non-member/default-role access. No native permissions are changed.
   const projects=await list('/api/v3/projects');if(projects.some(p=>p.public!==false))throw Error('OpenProject projects must be private to prevent default non-member access');
   for(const projectId of targets.keys())if(!projects.some(p=>String(p.id)===projectId))throw Error('Mapped native project unavailable');
   // The installed principal filter rejects locked users. Read the bounded
   // native membership collection and match the immutable principal link while
   // existing grants are corrected before a locked account is unlocked.
   const memberships=(await list('/api/v3/memberships')).filter(m=>m._links?.principal?.href==='/api/v3/users/'+id);
   for(const m of memberships){const projectId=m._links?.project?.href?.split('/').pop(),roles=targets.get(projectId);
    if(!roles)await request('/api/v3/memberships/'+numeric(m.id),'DELETE');
    else {await request('/api/v3/memberships/'+numeric(m.id),'PATCH',{_links:{roles:roles.map(r=>({href:'/api/v3/roles/'+r}))}});targets.delete(projectId);}
   }
   // OpenProject refuses new memberships for locked principals. Correct/remove
   // existing memberships first, then unlock with no stale grants, and add only
   // the intended memberships. A failed addition re-locks the account for retry.
   try{
    if(user.status==='locked')await request('/api/v3/users/'+id+'/lock','DELETE');
    for(const [projectId,roles]of targets)await request('/api/v3/memberships','POST',{_links:{principal:{href:'/api/v3/users/'+id},project:{href:'/api/v3/projects/'+projectId},roles:roles.map(r=>({href:'/api/v3/roles/'+r}))}});
   }catch(error){await request('/api/v3/users/'+id+'/lock','POST',{});throw error;}
   return {nativeUserId:id,enabled:true,memberships:Object.fromEntries(desired(assignments))};
  }
  const user=(await request('/api/users.info','POST',{id})).data;
  if(!user||user.id!==id||user.role==='admin')throw Error('Managed native identity unavailable');
  if(!enabled){if(!user.isSuspended)await request('/api/users.suspend','POST',{id});return {nativeUserId:id,enabled:false,memberships:Object.fromEntries(targets)};}
  // Private collections prevent residual viewer/member default access.
  const collections=await list('/api/collections.list',{});
  if(collections.some(c=>c.permission!==null))throw Error('Outline collections must be private to prevent default access');
  const role=assignments.some(a=>config.roles[a.role]?.role==='member')?'member':'viewer';
  if(user.role!==role)await request('/api/users.update_role','POST',{id,role});
  for(const c of collections){const permission=targets.get(c.id);if(permission){await request('/api/collections.add_user','POST',{id:c.id,userId:id,permission});targets.delete(c.id);}
   else {const members=await list('/api/collections.memberships',{id:c.id});if(members.some(m=>m.userId===id||m.user?.id===id))await request('/api/collections.remove_user','POST',{id:c.id,userId:id});}}
  if(targets.size)throw Error('Mapped Outline collection unavailable');
  if(user.isSuspended)await request('/api/users.activate','POST',{id});
  return {nativeUserId:id,enabled:true,roleId:role,memberships:Object.fromEntries(desired(assignments))};
 }
 return {ensure,sync};
}
module.exports={createAccountManager};

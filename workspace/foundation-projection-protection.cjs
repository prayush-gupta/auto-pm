'use strict';
// Read the installed tracker's actor-specific edit schema. No convention,
// description marker, or caller-supplied boolean proves mutation protection.
async function verify(p,{request,probe,adminRequest}={}){
 const token=process.env.AUTO_PM_FOUNDATION_PROJECTION_REVIEW_TOKEN;
 const root=process.env.OPENPROJECT_ADOPTION_URL||process.env.OPENPROJECT_URL;
 if(!request){
  if(!token||!root)throw Error('Configure an independently scoped tracker review identity to verify metadata protection');
  request=async path=>{
   const url=new URL(path,root);if(url.origin!==new URL(root).origin)throw Error('Foreign tracker schema link');
   const r=await fetch(url,{headers:{Authorization:'Basic '+Buffer.from('apikey:'+token).toString('base64')},redirect:'error',signal:require("./timeout-policy.cjs").signal("workspace.foundation-projection-protection.request.1",30000)});
   if(!r.ok)throw Error('Tracker permission inspection '+r.status);return r.json();
  };
  if(process.env.AUTO_PM_FOUNDATION_PERMISSION_PROBE==='1')probe=async wp=>{
   const r=await fetch(new URL('/api/v3/work_packages/'+wp.id,root),{method:'PATCH',redirect:'error',headers:{Authorization:'Basic '+Buffer.from('apikey:'+token).toString('base64'),'Content-Type':'application/json'},body:JSON.stringify({lockVersion:wp.lockVersion,subject:wp.subject,description:wp.description,_links:{type:{href:wp._links.type.href},parent:{href:wp._links.parent?.href||null},project:{href:wp._links.project.href}}}),signal:require("./timeout-policy.cjs").signal("workspace.foundation-projection-protection.request.2",30000)});
   return r.status;
  };
 }
 const actor=await request('/api/v3/users/me'),observed=[];
 if(!adminRequest){const service=require('./planning-v2/publication.cjs').client({featureId:p.id});adminRequest=path=>service('GET',path);}
 const serviceActor=await adminRequest('/api/v3/users/me');if(serviceActor.id===actor.id)throw Error('Independent non-service permission actor required');
 const project=String(p.content.openProject?.id||p.content.settings?.openProjectId),filters=encodeURIComponent(JSON.stringify([{project:{operator:'=',values:[project]}}]));
 const projectMetadata=await adminRequest('/api/v3/projects/'+project);if(projectMetadata.public!==false)throw Error('Phase 1 protected-project projection requires a verified private tracker project');
 const members=await require('./planning-v2/publication.cjs').collection((_method,path)=>adminRequest(path),'/api/v3/memberships?filters='+filters+'&pageSize=100');
 const principal=m=>m._links?.principal?.href,roles=m=>(m._links?.roles||[]).map(r=>r.href).sort();
 const reviewMembership=members.find(m=>principal(m)==='/api/v3/users/'+actor.id),reviewRoles=reviewMembership&&roles(reviewMembership);
 if(!reviewRoles?.length)throw Error('Review actor must represent the protected project role');
 for(const member of members){
  if(principal(member)==='/api/v3/users/'+serviceActor.id)continue;
  if(!roles(member).length||roles(member).some(role=>!reviewRoles.includes(role)))throw Error('Other project members have unverified mutation roles; use a consistently protected project/type');
 }
 for(const n of p.content.foundationExecution.nodes){
  if(!n.receipt?.trackerId)throw Error('Publish exact scope before permission inspection');
  const wp=await request('/api/v3/work_packages/'+n.receipt.trackerId),href=wp._links?.schema?.href;
  if(!href)throw Error('Installed tracker does not expose verifiable actor-specific mutation schema');
  const schema=await request(href);
  const fields=['description','type','parent','project'],writable=fields.some(field=>schema[field]?.writable!==false);
  let deniedPatch=null;
  if(writable){
   if(wp._links.update?.href||wp._links.updateImmediately?.href||!probe)throw Error('Actor-specific schema does not establish canonical metadata protection; verify a protected project/type with an authorized denial probe');
   deniedPatch=await probe(wp);if(deniedPatch!==403)throw Error('Canonical metadata mutation was not forbidden by the installed tracker');
  }
  observed.push({id:wp.id,schema:href,fields:Object.fromEntries(fields.map(k=>[k,schema[k]?.writable??null])),deniedPatch,protection:writable?'protected project; API mutation denied':'actor-specific field protection'});
 }
 if(!observed.length)throw Error('No protected canonical packages');
 return {verified:true,reference:'openproject:actor:'+actor.id,actorId:actor.id,serviceActorId:serviceActor.id,privateProject:projectMetadata.id,protectedMemberships:members.map(m=>({id:m.id,principal:principal(m),roles:roles(m)})),observed,at:new Date().toISOString()};
}
module.exports={verify};

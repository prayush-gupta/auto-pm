'use strict';
const crypto=require('node:crypto');
const instance=crypto.randomBytes(32);
async function storageReview({identity,pool,method,body,hostRequest,reply}){
 if(!identity.allowed||!identity.admin)return reply(403,{error:'Administrator sign-in required.'});
 if(method!=='POST')return reply(405,{error:'Use POST.'});
 const {action,kind='images',preview,ids,consent}=body||{};
 if(kind==='retention'){
  if(!['read','save','previewOld','removeOld'].includes(action))return reply(400,{error:'Invalid retention request.'});
  const {kind:ignored,...request}=body;
  try{return reply(200,await hostRequest('/retention',{body:request,recovery:true}));}
  catch(error){
   const safe=/^(Cleanup in progress|Settings changed|Check the retention values|Could not save|Docker could not complete|Selection changed)\b/.test(error.message);
   return reply(503,{error:safe?error.message:'Retention is unavailable. Check the local host service.'});
  }
 }
 if(kind==='models'){
  if(action!=='preview'||Object.keys(body).length!==2)return reply(400,{error:'Read-only inventory.'});
  try{
   const result=await hostRequest('/storage-review',{body});
   const runtime=require('./runtime.cjs').current();
   return reply(200,await require('./model-storage.cjs').classifyModels(pool,runtime,result.items,result.issues,result.loaded));
  }catch{return reply(503,{error:'Cannot verify local model storage or dependencies.'});}
 }
 const listing=['preview','archived'].includes(action);
 const measuring=action==='measure'&&kind==='images';
 const fields=['action'];
 if(body&&Object.hasOwn(body,'kind'))fields.push('kind');
 if(!listing)fields.push('preview');
 if(!listing&&!measuring)fields.push('ids');
 if(!listing&&!measuring&&['backups','images'].includes(kind)&&Array.isArray(body?.overrideIds)&&
    body.overrideIds.length&&new Set(body.overrideIds).size===body.overrideIds.length&&Array.isArray(ids)&&
    body.overrideIds.every(id=>ids.includes(id)))fields.push('overrideIds');
 if(action==='purge')fields.push('consent');
 const prefix=kind==='images'?/^sha256:[a-f0-9]{64}$/:kind==='wsl'?/^wsl:[a-f0-9]{64}$/:/^db:[a-f0-9]{64}$/;
 const valid=['images','backups','wsl'].includes(kind)&&body&&Object.keys(body).sort().join()===fields.sort().join()&&
  (listing||(typeof preview==='string'&&/^[a-f0-9]{64}$/.test(preview)&&(measuring||
   (['archive','restore','purge'].includes(action)&&(action!=='purge'||consent==='DELETE')&&
    Array.isArray(ids)&&ids.length>0&&new Set(ids).size===ids.length&&
    ids.every(id=>typeof id==='string'&&prefix.test(id))))));
 if(!valid)return reply(400,{error:'Invalid archive selection or confirmation.'});
 try{
  const actor=identity.userId||identity.login;
  if(!actor)return reply(403,{error:'Administrator identity required.'});
  const scope=crypto.createHmac('sha256',instance).update(JSON.stringify([!!identity.managed,actor])).digest('hex');
  const result=await hostRequest('/storage-review',{body:{...body,scope}});
  if(measuring?!result.sizes:!Array.isArray(listing?result.items:result.changed))throw Error();
  return reply(200,result);
 }catch{
  return reply(503,{error:'Storage could not be verified. Check the host service and scan again.'});
 }
}
module.exports={storageReview};

'use strict';
const {transaction}=require('../iam/transaction.cjs');
const {authentication,evaluate}=require('../iam/policy.cjs');
const {read,persist}=require('./service.cjs');
const {check,digest}=require('./revision.cjs');
const {intent,publish}=require('./delivery.cjs');
async function publishWork({pool,load,context,id,body,transport}){
 const {actorId}=context;
 const {version,workId,bindingRevision}=body;
 const locked=fn=>transaction(pool,async db=>{
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
  const auth=await load(context)(db,actorId);
  const row=await read(db,id,true);
  if(authentication(auth,false)||auth.serviceAuthority||auth.identity.id!==actorId||
   !['projects.create','integrations.manage'].every(operation=>evaluate(auth,{operation,scope:{workspaceId:row.workspace_id},interfaceAction:true}).allowed))
   throw Object.assign(Error('Project and integration management required'),{status:403});
  const pin=intent(id,row,workId,bindingRevision);
  const work=row.state.work.find(w=>w.id===workId);
  return fn(row,work,pin,async(type,publication)=>{
   work.publication=publication;
   work.destination=pin.destination;
   return persist(db,id,actorId,row.version,row.state,{type,workId,publication});
  });
 });
 const {pin,previous}=await locked((row,work,pin)=>{
  check(row.version===version,'Reload the current work before publishing');
  return {pin,previous:work.publication};
 });
 const call=transport||require('../planning-v2/publication.cjs').client({parentId:id});
 const receipt=await publish(pin,previous,async(method,path,payload)=>{
  if(method!=='POST')return call(method,path);
  // Hold the parent binding through the sole outbound write. The reservation
  // has already committed, even if this connection or the response is lost.
  return locked((row,work,current)=>{
   check(digest(current)===digest(pin)&&work.publication?.digest===digest(pin)&&!work.publication.trackerId,'Delivery changed');
   return call(method,path,payload);
  });
 },reservation=>locked((row,work,current,save)=>{
  check(version===row.version&&!work.publication&&digest(current)===digest(pin),'Delivery already reserved');
  return save('publication-reserved',reservation);
 }));
 return locked((row,work,current,save)=>{
  check(digest(current)===receipt.digest&&work.publication?.digest===receipt.digest,'Reconcile delivery before continuing');
  check(!row.state.work.some(w=>w.id!==workId&&w.publication?.trackerId===receipt.trackerId),'Work package already owned');
  if(work.publication.trackerId){
   check(work.publication.trackerId===receipt.trackerId,'Conflicting work package receipt');
   return {version:row.version,receipt};
  }
  return save('published',receipt);
 });
}
module.exports={publishWork};

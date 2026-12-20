'use strict';

const outbox=require('./planning-outbox.cjs');
const control=require('./project-control.cjs');

// Check the database clock, including when a worker wakes after suspension.
// The final transaction holds the claim row through the local commit.
async function assertOwner(db,event,lock=false){
 control.check();
 const result=await db.query(`SELECT id FROM pm_planning.event_outbox
  WHERE id=$1 AND project_id=$2 AND operation_id=$3 AND owner_token=$4
  AND topic='story_split_apply' AND status='sending' AND lease_until>clock_timestamp()
  ${lock?'FOR UPDATE':''}`,[event.id,event.project_id,event.operation_id,event.owner_token]);
 if(!result.rowCount)throw Object.assign(Error('Story split delivery ownership changed'),{code:'WORK_LEASE_LOST'});
 control.check();
}

async function deliver(pool,event){
 const lease=await require('./renewable-lease.cjs').acquire({
  key:'workspace.planning-outbox.lease.4',
  renew:async()=>{await outbox.renewDelivery(pool,event.id,event.owner_token);return true;}
 });
 try{
  const split=require('./story-splitting.cjs');
  const op=await split.get(pool,event.project_id,event.operation_id);
  const client=require('./planning-v2/publication.cjs').client({featureId:event.project_id});
  // Wait for the advisory locks to unwind even if an in-flight request loses its lease.
  await control.withSignal(lease.signal,()=>split.apply(pool,event,client));
  lease.check();
 }finally{await lease.stop();}
 lease.check();
}
module.exports={assertOwner,deliver};

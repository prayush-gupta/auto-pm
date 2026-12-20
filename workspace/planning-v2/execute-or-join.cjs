'use strict';
const {setTimeout:sleep}=require('node:timers/promises');
// Foundation and the durable dispatcher may reach the same saved run. Follow
// its owner instead of recording duplicate admission as a planning failure.
async function executeOrJoin(db,id,adapter,{engine=require('./engine.cjs'),wait=()=>sleep(1000)}={}){
 let joined=false;
 for(;;){
  const run=await engine.run(db,id);
  await engine.fresh(db,run);
  if(run.state==='complete')return run;
  if(joined&&['failed','blocked'].includes(run.state)){
   const detail=run.progress||{};
   throw Object.assign(Error(detail.error||'Delivery planning failed; inspect the saved planning run.'),{...detail,code:detail.code||'PLANNING_FAILED',planningRunId:id});
  }
  try{return await engine.execute(db,id,adapter);}
  catch(error){if(error.code!=='RUN_ALREADY_ACTIVE')throw error;joined=true;}
  await wait();
 }
}
module.exports={executeOrJoin};

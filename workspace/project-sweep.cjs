'use strict';

// Keep FIFO position across ticks. A second poll can admit newly configured
// projects even when an earlier integration is still waiting for its response.
function createProjectQueue({concurrency=3,onError}){
 if(!Number.isSafeInteger(concurrency)||concurrency<1)throw Error('Invalid sweep concurrency');
 const waiting=new Map(),running=new Map();
 function pump(){
  while(waiting.size&&running.size<concurrency){
   const [id,visit]=waiting.entries().next().value;
   waiting.delete(id);
   const task=Promise.resolve().then(()=>visit(id)).catch(error=>onError(error,id))
    .finally(()=>{running.delete(id);pump();});
   running.set(id,task);
  }
 }
 function schedule(rows,visit){
  const eligible=new Set(rows.map(row=>row.id));
  for(const id of waiting.keys())if(!eligible.has(id))waiting.delete(id);
  for(const id of eligible)if(!running.has(id))waiting.set(id,visit);
  pump();
 }
 async function drain(){
  while(running.size)await Promise.all([...running.values()]);
 }
 return {schedule,drain};
}

async function sweepProjects(rows,visit,concurrency=3){
 const errors=[];
 const queue=createProjectQueue({concurrency,onError:error=>errors.push(error)});
 queue.schedule(rows,visit);
 await queue.drain();
 if(errors.length)throw errors[0];
}
module.exports={createProjectQueue,sweepProjects};

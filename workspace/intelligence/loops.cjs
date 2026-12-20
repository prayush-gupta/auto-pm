'use strict';
function startLoops({tick,schedule,onError=()=>{},setInterval:repeat=global.setInterval,clearInterval:cancel=global.clearInterval}){
 let indexing=false,scheduling=false,closed=false;
 async function work(){if(closed||indexing)return;indexing=true;try{await tick();}catch{onError('worker');}finally{indexing=false;}}
 async function renew(){if(closed||scheduling)return;scheduling=true;try{await schedule();}catch{onError('schedules');}finally{scheduling=false;}}
 const worker=repeat(work,5000),scheduler=repeat(renew,60000);worker.unref?.();scheduler.unref?.();
 return {close(){closed=true;cancel(worker);cancel(scheduler);}};
}
module.exports={startLoops};

'use strict';

// One tick at a time. Stop prevents further admissions and waits for current work.
function startWorker({interval,task,onError}){
 let active=null,stopped=false;
 function tick(){
  if(stopped||active)return active;
  active=Promise.resolve().then(task).catch(onError).finally(()=>{active=null;});
  return active;
 }
 const timer=setInterval(tick,interval);
 timer.unref();
 return {tick,async stop(){stopped=true;clearInterval(timer);await active;}};
}
module.exports={startWorker};

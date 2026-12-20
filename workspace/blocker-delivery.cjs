// Durable outbox remains authoritative; this wake-up removes polling latency.
const {AsyncResource}=require('node:async_hooks');
let drain,active=null,requested=false;
function configure(handler){const scope=new AsyncResource('blocker-delivery');drain=()=>scope.runInAsyncScope(handler);}
async function wake(){
 if(!drain)return;
 requested=true;
 if(active)return active;
 active=(async()=>{
  do{requested=false;while(await drain()){} }while(requested);
 })();
 try{await active;}finally{active=null;}
}
module.exports={configure,wake};

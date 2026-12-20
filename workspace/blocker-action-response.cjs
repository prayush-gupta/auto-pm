const changes=new Set(['decide','publish','dismiss-dependency','replace-dependency','transition']);
function complete(action,result,{wake=()=>require('./blocker-delivery.cjs').wake(),onError=error=>console.error('Blocker delivery wake:',error.code||error.name)}={}){
 if(!changes.has(action))return result;
 // Each mutation commits its own durable follow-up events. Never make the
 // interactive response wait for recovery of unrelated project operations.
 Promise.resolve().then(wake).catch(onError);
 return {result,recovery:{queued:true}};
}
module.exports={complete};

const crypto=require('node:crypto');
function verify(raw,signature,secret){
 if(typeof raw!=='string'||raw.length>1400000||typeof signature!=='string'||!/^sha1=[a-f0-9]{40}$/i.test(signature)||typeof secret!=='string'||secret.length<1)throw Error('Invalid webhook signature');
 const bytes=Buffer.from(raw,'base64');if(bytes.length>1048576)throw Error('Webhook exceeds size limit');
 const expected=crypto.createHmac('sha1',secret).update(bytes).digest(),presented=Buffer.from(signature.slice(5),'hex');
 if(expected.length!==presented.length||!crypto.timingSafeEqual(expected,presented))throw Error('Invalid webhook signature');
 const payload=JSON.parse(bytes.toString('utf8'));if(typeof payload.action!=='string'||!payload.work_package||typeof payload.work_package!=='object')throw Error('Invalid tracker delivery');
 return {action:payload.action,work_package:payload.work_package,actor:payload.actor??null};
}
async function receive(pool,body){
 const row=(await pool.query("SELECT sealed FROM pm_live.producer_secrets WHERE source='openproject-webhook'")).rows[0];if(!row)throw Error('Webhook signing key unavailable');
 const stored=require('./connections.cjs').open(row.sealed);let keys;try{keys=JSON.parse(stored);}catch{keys=[stored];}if(!Array.isArray(keys)||keys.length>20)throw Error('Invalid signing configuration');let result;for(const key of keys){try{result=verify(body.raw,body.signature,key);break;}catch{}}if(!result)throw Error('Invalid webhook signature');
 return {...result,traceparent:/^00-[a-f0-9]{32}-[a-f0-9]{16}-[a-f0-9]{2}$/.test(body.traceparent||'')?body.traceparent:null};
}
module.exports={verify,receive};

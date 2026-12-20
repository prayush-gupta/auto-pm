'use strict';
// LISTEN accelerates invalidation. Every protected action still reads PostgreSQL.
function listener({createClient,invalidate,onUnavailable=()=>{},retryMs=1000}) {
 let client,timer,stopped=false,connecting=false;
 function unavailable() {
  invalidate();onUnavailable();
  if(client){const previous=client;client=null;void previous.end().catch(()=>{});}
  if(!stopped&&!timer)timer=setTimeout(()=>{timer=null;void connect();},retryMs);
 }
 async function connect() {
  if(stopped||connecting)return;connecting=true;
  try {
   const connection=createClient();client=connection;
   connection.on('error',unavailable);connection.on('end',()=>{if(client===connection)unavailable();});
   connection.on('notification',message=>{if(message.channel==='iam_revocations')invalidate();});
   await connection.connect();await connection.query('LISTEN iam_revocations');invalidate();
  } catch {unavailable();} finally {connecting=false;}
 }
 void connect();
 return {async close(){stopped=true;clearTimeout(timer);if(client){const previous=client;client=null;await previous.end();}}};
}
function guardStream({check,terminate,intervalMs=2000}) {
 if(intervalMs<1||intervalMs>2000)throw Error('Authorization interval exceeds budget');
 let closed=false,timer;
 async function tick() {
  if(closed)return;
  let valid=false;
  try {
   // A hung database check cannot keep a stream alive past the freshness budget.
   let deadline;
   try {valid=await Promise.race([check(),new Promise(resolve=>{deadline=require("./../timeout-policy.cjs").timer("workspace.iam.revocation.deadline.1",()=>resolve(false),2000);})]);}
   finally {clearTimeout(deadline);}
  } catch {valid=false;}
  if(closed)return;
  if(valid!==true){closed=true;terminate('authorization_unavailable_or_revoked');return;}
  timer=setTimeout(tick,intervalMs);
 }
 void tick();
 return {close(){closed=true;clearTimeout(timer);}};
}
module.exports={listener,guardStream};

'use strict';
const crypto=require('node:crypto'),fs=require('node:fs/promises'),path=require('node:path');
const audit=require('./audit.cjs');
function receipt(checkpoint,privateKey){const payload=audit.canonical({checkpointHash:audit.hash(checkpoint),receivedAt:new Date().toISOString()});return {payload,signature:crypto.sign('sha256',Buffer.from(payload),privateKey).toString('base64url')};}
// Run this handler under independent OS/key custody. It exposes append only;
// ordinary audit writers receive neither the destination directory nor its key.
function createSink({directory,auditPublicKey,receiptPrivateKey}){
 if(!directory||!auditPublicKey||!receiptPrivateKey)throw Error('Independent checkpoint custody required');
 let pending=Promise.resolve(),retainedHead;
 return async(req,res)=>{
  const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  if(req.url!=='/checkpoints'||req.method!=='POST')return reply(405,{error:'Append only'});
  let raw='';try{
   for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>8192)throw Error('Checkpoint too large');}
   const checkpoint=JSON.parse(raw);if(!checkpoint||Array.isArray(checkpoint)||Object.keys(checkpoint).sort().join(',')!=='payload,signature'||typeof checkpoint.payload!=='string'||typeof checkpoint.signature!=='string')throw Error('Invalid checkpoint envelope');if(!audit.verifyCheckpoint(checkpoint,auditPublicKey))throw Error('Invalid signature');
   const value=JSON.parse(checkpoint.payload);if(!/^[1-9][0-9]*$/.test(value.sequence)||!/^[a-f0-9]{64}$/.test(value.head)||!Number.isFinite(Date.parse(value.at)))throw Error('Invalid checkpoint');
   const store=async()=>{
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    if(retainedHead===undefined){
     let recovered=null;const heads=new Map();
     for(const name of await fs.readdir(directory)){
      if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
      const previous=JSON.parse(await fs.readFile(path.join(directory,name),'utf8'));if(!audit.verifyCheckpoint(previous,auditPublicKey))throw Error('Custody integrity failed');const head=JSON.parse(previous.payload);
      if(!/^[1-9][0-9]*$/.test(head.sequence)||!/^[a-f0-9]{64}$/.test(head.head)||name!==audit.hash(previous)+'.json')throw Error('Custody integrity failed');
      if(heads.has(head.sequence)&&heads.get(head.sequence)!==head.head)throw Error('Retained checkpoint fork');heads.set(head.sequence,head.head);
      if(!recovered||BigInt(head.sequence)>BigInt(recovered.sequence))recovered=head;
     }
     retainedHead=recovered;
    }
    if(retainedHead&&(BigInt(retainedHead.sequence)>BigInt(value.sequence)||retainedHead.sequence===value.sequence&&retainedHead.head!==value.head))throw Error('Checkpoint regression or fork');
    const file=path.join(directory,audit.hash(checkpoint)+'.json');
    try{const handle=await fs.open(file,'wx',0o600);try{await handle.writeFile(JSON.stringify(checkpoint));await handle.sync();}finally{await handle.close();}}catch(error){if(error.code!=='EEXIST')throw error;}
    const dir=await fs.open(directory,'r');try{await dir.sync();}finally{await dir.close();}
    retainedHead=value;return receipt(checkpoint,receiptPrivateKey);
   };
   const next=pending.then(store);pending=next.catch(()=>{});return reply(201,await next);
  }catch{return reply(403,{error:'Checkpoint delivery rejected'});}
 };
}
async function deliver({checkpoint,url,receiptPublicKey,isolated=false,fetchImpl=fetch}){
 const target=new URL(url);
 if(target.username||target.password||target.hash||target.protocol!=='https:'&&!(isolated&&target.protocol==='http:'&&['127.0.0.1','localhost'].includes(target.hostname)))throw Error('Independent secure checkpoint destination required');
 const response=await fetchImpl(target,{method:'POST',redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.iam.checkpoint-delivery.request.1",5000),headers:{'Content-Type':'application/json'},body:JSON.stringify(checkpoint)});
 if(response.status!==201)throw Error('Checkpoint delivery failed');
 let raw='';for await(const chunk of response.body){raw+=Buffer.from(chunk).toString('utf8');if(Buffer.byteLength(raw)>8192)throw Error('Invalid checkpoint receipt');}
 const accepted=JSON.parse(raw);
 if(!crypto.verify('sha256',Buffer.from(accepted.payload),receiptPublicKey,Buffer.from(accepted.signature,'base64url')))throw Error('Unverified checkpoint receipt');
 const claims=JSON.parse(accepted.payload);
 if(claims.checkpointHash!==audit.hash(checkpoint)||!Number.isFinite(Date.parse(claims.receivedAt)))throw Error('Checkpoint receipt mismatch');
 return accepted;
}
module.exports={createSink,deliver};

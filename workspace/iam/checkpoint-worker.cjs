'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),audit=require('./audit.cjs');
const {deliver}=require('./checkpoint-delivery.cjs');
function createWorker({pool,directory,privateKey,receiptPublicKey,url,isolated=false}){
 if(!pool||!directory||!privateKey||!receiptPublicKey||!url)throw Error('Independent checkpoint delivery configuration required');
 crypto.createPublicKey(receiptPublicKey);const target=new URL(url);if(target.username||target.password||target.hash||target.protocol!=='https:'&&!(isolated&&target.protocol==='http:'&&['127.0.0.1','localhost'].includes(target.hostname)))throw Error('Secure independent checkpoint destination required');
 const publicKey=crypto.createPublicKey(privateKey).export({type:'spki',format:'pem'});
 let busy=false,lastStatus={status:'initializing'};
 const file=name=>path.join(directory,name+'.json');
 async function read(name){try{return JSON.parse(await fs.readFile(file(name),'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
 async function save(name,value){
  const temporary=file(name)+'.tmp',handle=await fs.open(temporary,'w',0o600);
  try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
  await fs.rename(temporary,file(name));const dir=await fs.open(directory,'r');try{await dir.sync();}finally{await dir.close();}
 }
 function verified(previous){
  if(!audit.verifyCheckpoint(previous.checkpoint,publicKey)||!crypto.verify('sha256',Buffer.from(previous.receipt.payload),receiptPublicKey,Buffer.from(previous.receipt.signature,'base64url'))||JSON.parse(previous.receipt.payload).checkpointHash!==audit.hash(previous.checkpoint))throw Error('Checkpoint delivery state integrity failed');
 }
 async function runOne(){
  if(busy)return {status:'busy'};busy=true;
  try{
   await fs.mkdir(directory,{recursive:true,mode:0o700});
   let checkpoint=await read('pending');
   if(checkpoint&&!audit.verifyCheckpoint(checkpoint,publicKey))throw Error('Pending checkpoint integrity failed');
   if(!checkpoint){
    const previous=await read('delivered');if(previous)verified(previous);
    const head=(await pool.query('SELECT sequence,event_hash FROM iam.audit_events ORDER BY sequence DESC LIMIT 1')).rows[0];
    if(!head)return lastStatus={status:'empty'};
    if(previous){const anchor=JSON.parse(previous.checkpoint.payload);if(BigInt(head.sequence)<BigInt(anchor.sequence)||String(head.sequence)===anchor.sequence&&head.event_hash!==anchor.head)throw Error('Audit checkpoint regression');if(String(head.sequence)===anchor.sequence)return lastStatus={status:'current',sequence:anchor.sequence};}
    checkpoint=audit.signCheckpoint({sequence:head.sequence,head:head.event_hash},privateKey);
    await save('pending',checkpoint);
   }
   const receipt=await deliver({checkpoint,url,receiptPublicKey,isolated});
   await save('delivered',{checkpoint,receipt});await fs.unlink(file('pending'));
   return lastStatus={status:'delivered',sequence:JSON.parse(checkpoint.payload).sequence};
  }catch(error){lastStatus={status:'delivery_failed'};throw error;}
  finally{busy=false;}
 }
 return {runOne,status:()=>({...lastStatus})};
}
module.exports={createWorker};

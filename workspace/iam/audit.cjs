'use strict';
const crypto=require('node:crypto');
function canonical(value) {
 if(value===null||typeof value!=='object')return JSON.stringify(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
}
// Payloads contain metadata only. Raw prompts, output and arbitrary nested objects
// cannot enter this writer or export surface.
const FIELDS=new Set(['from','to','status','reasonCode','assignmentId','capability','version','count','system','externalId']);
function sanitize(payload={}) {
 const result={};
 for(const [key,value] of Object.entries(payload))if(FIELDS.has(key)&&['string','number','boolean'].includes(typeof value))result[key]=typeof value==='string'?value.slice(0,200):value;
 return result;
}
const hash=value=>crypto.createHash('sha256').update(canonical(value)).digest('hex');
function eventData(event) {
 return {actorId:event.actorId||null,serviceId:event.serviceId||null,workspaceId:event.workspaceId||null,
 projectId:event.projectId||null,operation:event.operation,resource:event.resource||null,decision:event.decision,
 correlationId:event.correlationId,payload:sanitize(event.payload)};
}
async function append(db,event) {
 if(!event.operation||!event.decision||!event.correlationId)throw Error('Incomplete audit event');
 await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:audit-chain',0))");
 const previous=(await db.query('SELECT event_hash FROM iam.audit_events ORDER BY sequence DESC LIMIT 1')).rows[0]?.event_hash||'0'.repeat(64);
 const data=eventData(event),at=new Date().toISOString(),digest=hash({previous,at,...data});
 const row=(await db.query(`INSERT INTO iam.audit_events(at,actor_id,service_id,workspace_id,project_id,operation,resource,decision,correlation_id,payload,previous_hash,event_hash)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING sequence,event_hash`,
 [at,data.actorId,data.serviceId,data.workspaceId,data.projectId,data.operation,data.resource,data.decision,data.correlationId,data.payload,previous,digest])).rows[0];
 return row;
}
function verifyChain(rows,anchor='0'.repeat(64)) {
 let previous=anchor;
 for(const row of rows) {
  const event={actorId:row.actor_id,serviceId:row.service_id,workspaceId:row.workspace_id,projectId:row.project_id,
   operation:row.operation,resource:row.resource,decision:row.decision,correlationId:row.correlation_id,payload:row.payload};
  if(canonical(row.payload)!==canonical(sanitize(row.payload))||row.previous_hash!==previous||hash({previous,at:new Date(row.at).toISOString(),...eventData(event)})!==row.event_hash)return {valid:false,sequence:row.sequence};
  previous=row.event_hash;
 }
 return {valid:true,head:previous,count:rows.length};
}
function signCheckpoint({sequence,head},privateKey) {
 const payload=canonical({sequence:String(sequence),head,at:new Date().toISOString()});
 return {payload,signature:crypto.sign('sha256',Buffer.from(payload),privateKey).toString('base64url')};
}
function verifyCheckpoint(checkpoint,publicKey) {
 return crypto.verify('sha256',Buffer.from(checkpoint.payload),publicKey,Buffer.from(checkpoint.signature,'base64url'));
}
// The checkpoint must come from independently retained custody, not the database
// being checked. Rows cover the complete chain from genesis through that anchor.
function verifyAnchoredChain(rows,checkpoint,publicKey) {
 try {
  if(!verifyCheckpoint(checkpoint,publicKey))return {valid:false,reason:'checkpoint_signature'};
  const expected=JSON.parse(checkpoint.payload);
  if(!/^[1-9][0-9]*$/.test(expected.sequence)||!/^[a-f0-9]{64}$/.test(expected.head)||!Number.isFinite(Date.parse(expected.at)))return {valid:false,reason:'checkpoint_format'};
  const verified=verifyChain(rows);if(!verified.valid)return verified;
  let previous=0n,anchored=false;
  for(const row of rows){
   const sequence=String(row.sequence);
   if(!/^[1-9][0-9]*$/.test(sequence)||BigInt(sequence)<=previous)return {valid:false,reason:'sequence_order'};
   previous=BigInt(sequence);
   if(sequence===expected.sequence){if(row.event_hash!==expected.head)return {valid:false,reason:'checkpoint_head'};anchored=true;}
  }
  return anchored?{...verified,anchoredSequence:expected.sequence}:{valid:false,reason:'checkpoint_missing'};
 }catch{return {valid:false,reason:'checkpoint_invalid'};}
}
module.exports={canonical,sanitize,hash,eventData,append,verifyChain,signCheckpoint,verifyCheckpoint,verifyAnchoredChain};

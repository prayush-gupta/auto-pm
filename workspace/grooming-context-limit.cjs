'use strict';
const {randomUUID}=require('node:crypto');
const {hash}=require('./planning-modes.cjs');
async function retain(pool,project,error){
 if(error.code!=='GROOMING_CONTEXT_LIMIT'||!error.splitEligible||!error.packetId)return;
 const result={code:error.code,packetId:error.packetId,storyId:error.storyId,storyRevision:error.storyRevision,splitEligible:true,reason:error.message,stage:'post_synthesis'};
 await pool.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
 VALUES($1,$2,'grooming_context_limit',$3,$4,'succeeded',1,$5,now()) ON CONFLICT(idempotency_key) DO NOTHING`,[randomUUID(),project,'grooming-context-limit:'+error.packetId,hash(result),result]);
 try{const packet=await require('./grooming-packet.cjs').read(error.packetId);if(packet)await require('./grooming-references.cjs').queue(pool,project,packet);}catch{ /* Delivery retries independently; retain the original context-limit outcome. */ }
}
async function run(pool,project,action){try{return await action();}catch(error){await retain(pool,project,error);throw error;}}
module.exports={retain,run};

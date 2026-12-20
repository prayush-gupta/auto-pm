const {validate,producerEnvelope}=require('./live-desk-contracts.cjs');
const {transaction,ingest}=require('./live-desk.cjs');
async function enqueue(pool,event){const e=validate(event);await pool.query('INSERT INTO pm_live.outbox(id,project_id,envelope) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING',[e.event_uid,e.project_id,producerEnvelope(e)]);return e.event_uid;}
async function drain(pool,{limit=100}={}){
 let delivered=0;
 // SKIP LOCKED allows independent producer workers; acknowledge only after the event commits.
 for(let i=0;i<limit;i++){
  const result=await transaction(pool,async c=>{
   const row=(await c.query('SELECT * FROM pm_live.outbox WHERE delivered_at IS NULL AND available_at<=now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1')).rows[0];
   if(!row)return null;
   try{await ingest(pool,row.envelope);await c.query('UPDATE pm_live.outbox SET delivered_at=now() WHERE id=$1',[row.id]);return true;}
   catch{await c.query("UPDATE pm_live.outbox SET attempts=attempts+1,available_at=now()+($2 * interval '1 second') WHERE id=$1",[row.id,Math.min(300,2**Math.min(row.attempts,8))*(0.75+Math.random()/2)]);return false;}
  });if(result===null)break;if(result)delivered++;
 }
 return delivered;
}
async function health(pool){return (await pool.query('SELECT count(*) FILTER(WHERE delivered_at IS NULL) AS pending,min(created_at) FILTER(WHERE delivered_at IS NULL) AS oldest FROM pm_live.outbox')).rows[0];}
module.exports={enqueue,drain,health};

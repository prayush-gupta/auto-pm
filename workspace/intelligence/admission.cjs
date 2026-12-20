'use strict';
// Coordinate with the existing broker's row-lock admission, without storing
// prompts, creating a second lane, or changing its lease/residency state.
function createAdmission({pool,model}){
 async function available(){return (await pool.query('SELECT rag.try_model_admission() AS allowed')).rows[0]?.allowed===true;}
 async function run(infer){
  const db=await pool.connect();let broken=false;
  try{
   await db.query('BEGIN');await require('../timeout-policy.cjs').database(db,'intelligence');
   if(!(await db.query('SELECT rag.try_model_admission() AS allowed')).rows[0]?.allowed)throw Error('Local inference is busy');
   const pinned=(await db.query("SELECT pinned_model,idle_ttl_s FROM pm_planning.model_lanes WHERE residency_policy='pinned'")).rows;
   if(pinned.some(p=>p.pinned_model!==model))throw Error('Configured pinned model has priority');
   const result=await infer();await db.query('COMMIT');return result;
  }catch(error){try{await db.query('ROLLBACK');}catch{broken=true;}throw error;}finally{db.release(broken);}
 }
 return {available,run};
}
module.exports={createAdmission};

'use strict';
const {Pool}=require('pg'),service=require('./service.cjs');
async function sweep(pool){
 const bindings=(await pool.query('SELECT * FROM pm_reporting.source_bindings WHERE tracker_project IS NOT NULL ORDER BY id')).rows,outcomes=[];
 for(const binding of bindings){
  const project=binding.id;
  try{
   const interrupted=(await pool.query("SELECT request_key FROM pm_reporting.operations WHERE project_id=$1 AND kind='sync' AND actor='scheduler' AND state IN ('running','reconcile') ORDER BY created_at LIMIT 1",[project])).rows[0];
   outcomes.push({project,...await service.sync(pool,project,{daily:true,binding,key:interrupted?.request_key})});
  }catch(error){outcomes.push({project,state:'failed',reason:error.message});}
 }
 return outcomes;
}
async function main(){
 if(!process.env.REPORTING_REFRESH_DATABASE_URL)throw Error('Set the reporting-only refresh database credential');
 const pool=new Pool({connectionString:process.env.REPORTING_REFRESH_DATABASE_URL,max:2});
 for(;;){try{console.log(JSON.stringify(await sweep(pool)));}catch(error){console.error('Reporting sweep failed:',error.message);}await new Promise(resolve=>setTimeout(resolve,60000));}
}
if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={sweep};

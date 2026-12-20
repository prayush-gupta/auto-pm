const ACTOR='AUTO Mode (LLM)';
async function settings(pool,projectId){
 const row=(await pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
 if(!row)throw Error('Project unavailable');
 return {enabled:row.content?.liveExecutionAuto?.enabled===true};
}
async function configure(pool,projectId,body,actor){
 if(typeof body.enabled!=='boolean')throw Error('AUTO Mode requires a boolean enabled value');
 await pool.query("UPDATE pm_workspace.features SET content=jsonb_set(coalesce(content,'{}'::jsonb),'{liveExecutionAuto}',$2::jsonb) WHERE id=$1",[projectId,JSON.stringify({enabled:body.enabled,actor,updatedAt:new Date().toISOString()})]);
 return settings(pool,projectId);
}
async function sweep(pool,service,submit,integrations,schedule=require('./project-sweep.cjs').sweepProjects,{qaOnly=false}={}){
 const projects=(await pool.query("SELECT id FROM pm_workspace.features WHERE content->'liveExecutionAuto'->>'enabled'='true' ORDER BY id")).rows;
 await schedule(projects,async id=>{
  try{await require('./project-control.cjs').run(id,async()=>{
   const {rows:[feature]}=await pool.query('SELECT * FROM pm_workspace.features WHERE id=$1',[id]);
   if(feature?.content?.liveExecutionAuto?.enabled!==true)return;
   if(feature?.content?.integrationTracker?.connectionId){
    if(!integrations)throw Error('Integration Manager is unavailable for the qualified tracker.');
    const qualified=require('./integrations/qualified-schedule.cjs');
    await qualified.withAutomaticScope(pool,integrations,id,async()=>{
     await qualified.scheduleQA(pool,feature,ACTOR);
     if(!qaOnly)await qualified.groom(pool,feature,service.verifyQualifiedPublication);
    });
    return;
   }
   if(integrations&&Object.values(feature.content.jobs??{}).some(i=>i.integration)){
    const qualified=require('./integrations/qualified-schedule.cjs');
    await qualified.withAutomaticScope(pool,integrations,id,()=>qualified.scheduleQA(pool,feature,ACTOR));
   }
   if(qaOnly)return;
   await service.autoAnswer(id,()=>settings(pool,id));
   if(!(await settings(pool,id)).enabled)return;
   await service.recover(id);
   await require('./live-desk-native.cjs').sync(pool,id);
   const run=(await require('./bootstrap/state.cjs').inspect(pool,id)).find(r=>r.lifecycle!=='active');
   if(run&&submit)await require('./bootstrap/automation.cjs').advance(pool,id,ACTOR,run.id,submit,{retry:true});
  });}catch(error){if(!['PROJECT_EXECUTION_HELD','PROJECT_EXECUTION_STOPPED'].includes(error.code))console.error('AUTO Mode clarification processing requires recovery',id,error.code||error.name);}
 });
}
module.exports={ACTOR,settings,configure,sweep};

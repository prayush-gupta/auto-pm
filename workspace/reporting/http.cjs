'use strict';
const service=require('./service.cjs'),engine=require('./engine.cjs'),artifacts=require('./artifacts.cjs'),{storage}=require('../iam/context.cjs');
const uuid=/^[a-f0-9-]{36}$/i;
async function inProject(pool,id,fn){
 if(!uuid.test(id||''))throw Error('Invalid project');
 const scope=storage.getStore();
 if(!scope?.context)throw Object.assign(Error('Reporting requires managed project identity'),{status:403});
 // Native engine authoring never inherits platform administration as membership.
 const member=scope.trustedState?.assignments?.some(a=>a.scope==='project'&&a.projectId===id&&!a.revoked);
 if(scope.trustedState&&!member)throw Object.assign(Error('Project membership required'),{status:403});
 // A scoped pool re-evaluates source access on its own transaction before reading.
 const project=(await pool.query('SELECT id,workspace_id FROM pm_workspace.features WHERE id=$1',[id])).rows[0];
 // Cross-project project lookup itself must run in the source scope; callers use
 // the known workspace from the authenticated request and SQL denies mismatches.
 const request={...scope.request,operation:'reporting.use',scope:{projectId:id,workspaceId:project?.workspace_id||scope.request.scope.workspaceId}};
 return storage.run({...scope,request},fn);
}
async function source(pool,project,id,checkpointId,sourceScope){
 const scope=storage.getStore();if(!scope)throw Error('Managed scope required');
 const request={...scope.request,operation:'reporting.use',scope:sourceScope||{...scope.request.scope,projectId:project}};
 return storage.run({...scope,request},()=>inProject(pool,project,async()=>{
  const value=await service.inspect(pool,project,id);
  if(checkpointId){const c=(await pool.query('SELECT design,plan FROM pm_reporting.checkpoints WHERE project_id=$1 AND report_id=$2 AND id=$3',[project,id,checkpointId])).rows[0];if(!c)throw Error('Source checkpoint unavailable');return c;}
  return value;
 }));
}
async function handle({pool,req,res,url,project,part,body,identity,json}){
 try{
  if(process.env.AUTO_PM_IAM_MODE!=='enforce')return json(res,503,{error:'Reports require managed identity and project membership'});
  return await inProject(pool,project,()=>require('../project-control.cjs').run(project,async()=>{
   if(part==='engine'||part?.startsWith('engine/'))return engine.proxy({project,req,res,url,body});
   if(part==='records'&&req.method==='GET'){
    const feature=await service.project(pool,project);
    const records=await require('./activity.cjs').collect(pool,feature,{includeAlerts:true});
    const snapshot=(await pool.query('SELECT rows,refreshed_at,mapping,error FROM pm_reporting.current_data WHERE project_id=$1',[project])).rows[0];
    const linked=Number(req.featureScope?.trackerProjectId);
    const current=linked>0&&Number(snapshot?.mapping?.trackerId)===linked;
    if(current)for(const item of snapshot.rows||[]){
     records.push({source:'OpenProject',record_type:item.type,reference:String(item.id),label:item.subject,state:item.status,recorded_at:item.updatedAt||null,quantity:1,
      epic:item.epic||null,assignee:item.assignee||null,due:item.end||null,closed:item.closed===true,
      blocks:[...new Set((item.dependencies||[]).filter(link=>link.type==='blocks'&&link.from===item.id).map(link=>String(link.to)))]});
    }
    res.setHeader('Cache-Control','private, no-store');
    return json(res,200,{records,tracker:!linked?'Not linked':!current?'Not synced':snapshot.error?'Stale':'Synced',
     refreshedAt:snapshot?.refreshed_at||null,warnings:snapshot?.mapping?.warnings||[]});
   }
   if(!part&&req.method==='GET'){
    await require('./readiness.cjs').check(pool);
    await service.project(pool,project);
    const reports=await service.list(pool,project);
    const data=(await pool.query('SELECT refreshed_at,attempted_at,next_due,error,generation,mapping,policy,rows FROM pm_reporting.current_data WHERE project_id=$1',[project])).rows[0]||{};
    if(data.rows){data.metrics=require('./metrics.cjs').rollup(data.rows);data.undated=data.rows.filter(r=>r.undated).map(r=>({id:r.id,subject:r.subject,type:r.type}));delete data.rows;}
    return json(res,200,{reports,data,engine:'superset',engineVersion:'6.1.0'});
   }
   if(part==='settings'&&req.method==='POST'){
    const data=(await pool.query('SELECT mapping FROM pm_reporting.current_data WHERE project_id=$1',[project])).rows[0];
    if(!data?.mapping?.types)throw Error('Sync once to discover tracker field mappings');
    const policy=body.policy;
    if(!policy||Object.keys(policy).some(k=>!['taskTypeIds','excludedStatusIds','riskField','riskTypeId','riskFields'].includes(k))||!Array.isArray(policy.taskTypeIds)||!Array.isArray(policy.excludedStatusIds)||policy.taskTypeIds.some(id=>!data.mapping.types.some(t=>t.id===id))||policy.excludedStatusIds.some(id=>!data.mapping.statuses.some(s=>s.id===id)))throw Error('Invalid discovered tracker mapping');
    const fields=data.mapping.customFields||[];
    if(policy.riskField&&!fields.includes(policy.riskField)||policy.riskTypeId&&!data.mapping.types.some(t=>t.id===policy.riskTypeId)||policy.riskFields&&Object.entries(policy.riskFields).some(([key,value])=>!['probability','impact','owner','mitigation'].includes(key)||value&&!fields.includes(value)))throw Error('Invalid risk field mapping');
    await pool.query('UPDATE pm_reporting.current_data SET policy=$2,next_due=now() WHERE project_id=$1',[project,policy]);
    return json(res,200,{ok:true});
   }
   const trackerId=req.featureScope?.trackerProjectId;
   if(part==='sync'&&req.method==='POST')return json(res,200,await service.sync(pool,project,{trackerId,key:body.operationId}));
   if(part==='daily'&&req.method==='POST')return json(res,200,await service.sync(pool,project,{trackerId,daily:true,key:body.operationId}));
   const retry=part?.match(/^operations\/([a-f0-9-]{36})\/retry$/i);
   if(retry&&req.method==='POST'){
    const intent=await require('./operations.cjs').intent(pool,project,retry[1]);
    let sourceVerified=false;
    if(intent.kind==='mutate'&&intent.request.body?.action==='import'){
     const original=intent.request.body,state=storage.getStore()?.trustedState;
     const membership=state?.assignments?.find(a=>a.scope==='project'&&a.projectId===original.sourceProject&&!a.revoked);
     if(!membership)throw Object.assign(Error('Source project membership required to recover this import'),{status:403});
     await source(pool,original.sourceProject,original.sourceReport,original.checkpointId,{projectId:original.sourceProject,workspaceId:membership.workspaceId});
     sourceVerified=true;
    }
    return json(res,200,await service.reconcile(pool,project,retry[1],identity.userId||identity.login,{sourceVerified,trackerId}));
   }
   if(part==='create'&&req.method==='POST')return json(res,201,await service.create(pool,project,body.title,body.operationId));
   const match=part?.match(/^([a-f0-9-]{36})(?:\/(design|history|mutate|chat|prepare|publish|preview|download))?$/i);
   if(!match)return json(res,404,{error:'Unknown reporting route'});
   const [,id,action='design']=match;
   if(action==='design'&&req.method==='GET')return json(res,200,await service.inspect(pool,project,id));
   if(action==='history'&&req.method==='GET'){await service.report(pool,project,id);return json(res,200,(await pool.query('SELECT id,name,author,created_at,design_token FROM pm_reporting.checkpoints WHERE project_id=$1 AND report_id=$2 ORDER BY created_at DESC',[project,id])).rows);}
   if(action==='mutate'&&req.method==='POST'){
    const imported=body.action==='import'?await source(pool,body.sourceProject,body.sourceReport,body.checkpointId,req.reportingSourceScope):undefined;
    return json(res,200,await service.mutate(pool,project,id,body,identity.userId||identity.login,imported));
   }
   if(action==='chat'&&req.method==='POST')return json(res,200,await service.chat(pool,project,id,body,identity.userId||identity.login));
   if(action==='prepare'&&req.method==='POST')return json(res,200,await artifacts.prepare(pool,project,identity.userId,id,body));
   if(['preview','download','publish'].includes(action)){
    await service.report(pool,project,id);
    if(action==='publish'&&req.method==='POST'&&uuid.test(body.operationId||'')){const receipt=(await pool.query('SELECT operation_id FROM pm_reporting.publications WHERE operation_id=$1 AND project_id=$2 AND report_id=$3',[body.operationId,project,id])).rows[0];if(receipt)return json(res,200,await require('./publication.cjs').publish(pool,project,id,body.operationId));}
    const j=await artifacts.get(pool,project,identity.userId,body.jobId||url.searchParams.get('job'));
    if(j.report!==id)return json(res,404,{error:'Report job unavailable'});await artifacts.current(pool,j);
    if(action==='publish'&&req.method==='POST')return json(res,200,await require('./publication.cjs').publish(pool,project,id,body.operationId,j));
    if(action==='download'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.presentationml.presentation','Content-Disposition':'attachment; filename="report.pptx"','Cache-Control':'no-store'});res.end(Buffer.from(j.pptx,'base64'));return;}
    if(action==='preview'&&req.method==='GET'){const n=Number(url.searchParams.get('slide'));if(!Number.isSafeInteger(n)||!j.previews[n])return json(res,404,{error:'Slide unavailable'});res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store'});res.end(Buffer.from(j.previews[n],'base64'));return;}
   }
   return json(res,405,{error:'Unsupported reporting method'});
  },{admitted:true}));
 }catch(error){if(res.headersSent||res.destroyed){if(!res.writableEnded)res.end();return;}return json(res,error.status||(/invalid|malformed|unsupported|requires|enter |name |split |shorten |map |bind /i.test(error.message)?422:503),{error:error.message,code:error.code,operationId:error.operationId});}
}
module.exports={handle,inProject,source};

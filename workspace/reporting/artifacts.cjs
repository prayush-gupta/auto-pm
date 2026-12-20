'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),engine=require('./engine.cjs'),service=require('./service.cjs'),designs=require('./design.cjs'),operations=require('./operations.cjs');
const MAX_JOB_BYTES=32*1024*1024;
let active=0;
const digest=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
async function boundedJSON(response){
 const reader=response.body.getReader();let size=0;const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_JOB_BYTES)throw Object.assign(Error('Presentation exceeds the preview budget; split the slide plan'),{status:413});chunks.push(Buffer.from(value));}}
 catch(error){await reader.cancel();throw error;}
 return {value:JSON.parse(Buffer.concat(chunks).toString('utf8')),bytes:size};
}
async function prepare(pool,project,actor,id,body){
 if(active>=2)throw Object.assign(Error('Preview queue full; retry after an active preview finishes'),{status:429});
 active++;
 try{
 const job=await operations.run(pool,{project,report:id,kind:'render',actor,key:body.operationId,request:{revision:body.revision,token:body.token},validate:async(_op,out)=>{
  const latest=await engine.call(project,'design',{id:out.engineId},_op.signal),data=await engine.call(project,'data-state',{},_op.signal);
  if(latest.token!==out.designToken||String(data.generation)!==String(out.nativeGeneration))throw operations.conflict('Native data or design changed; output was discarded');
 }},
  async db=>{
   await db.query('SELECT pm_reporting.expire_previews($1)',[project]);
   const usage=(await db.query("SELECT count(*)::int AS n,coalesce(sum(result_bytes),0)::bigint AS bytes FROM pm_reporting.operations WHERE project_id=$1 AND kind='render' AND state='completed' AND finished_at>now()-interval '30 minutes'",[project])).rows[0];
   if(usage.n>=20||Number(usage.bytes)+MAX_JOB_BYTES>128*1024*1024)throw Object.assign(Error('Preview storage budget full; wait for older previews to expire'),{status:429});
   const r=await service.report(db,project,id,true);
   if(String(r.revision)!==String(body.revision))throw operations.conflict('Report changed; reload before preparing');
   const data=(await db.query('SELECT refreshed_at,generation,native_generation,error FROM pm_reporting.current_data WHERE project_id=$1',[project])).rows[0];
   if(!data?.refreshed_at||data.native_generation==null)throw Error('Sync project data with the versioned engine before preparing a report');
   return {r,data};
  },
  async op=>{
   const {r,data}=op.expected;
   const native=await engine.call(project,'design',{id:r.engine_id},op.signal);
   const nativeData=await engine.call(project,'data-state',{},op.signal);
   if(String(nativeData.generation)!==String(data.native_generation))throw operations.conflict('Native data differs from the verified cache; sync before preparing');
   if(native.token!==body.token)throw operations.conflict('Design changed; reload before preparing');
   const plan=designs.validatePlan(r.plan,native.design),b=engine.binding(project);
   if(!process.env.AUTO_PM_REPORTING_RENDERER_URL||!process.env.AUTO_PM_REPORTING_RENDERER_TOKEN_FILE)throw Object.assign(Error('Python 3.12 renderer is not configured'),{status:503});
   // The durable project operation prevents refresh/mutation while this stable
   // data generation is captured. Native editor changes invalidate the result.
   const signal=require('../project-control.cjs').signal(AbortSignal.any([op.signal,require("./../timeout-policy.cjs").signal("workspace.reporting.artifacts.request.1",240000)]));
   const response=await fetch(new URL('/render',process.env.AUTO_PM_REPORTING_RENDERER_URL),{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+fs.readFileSync(process.env.AUTO_PM_REPORTING_RENDERER_TOKEN_FILE,'utf8').trim()},body:JSON.stringify({project,engineOrigin:b.origin,engineToken:b.token,engineId:r.engine_id,design:native.design,plan,title:native.design.title,refreshedAt:new Date(data.refreshed_at).toISOString()}),signal});
   const {value,bytes}=await boundedJSON(response);
   if(!response.ok)throw Object.assign(Error(value.error||'Report rendering failed'),{status:response.status});
   const after=await engine.call(project,'design',{id:r.engine_id},op.signal);
   if(after.token!==native.token)throw operations.conflict('Design changed while rendering; output was discarded');
   return {id:op.id,project,actor,report:id,engineId:r.engine_id,designToken:native.token,nativeGeneration:nativeData.generation,revision:r.revision,planDigest:digest(plan),generation:data.generation,
    refreshedAt:new Date(data.refreshed_at).toISOString(),title:native.design.title,
    scope:native.design.charts.map(chart=>({item:chart.name,filters:chart.params.adhoc_filters||[],timeRange:chart.params.time_range||'No filter'})),
    bytes,plan,items:value.items,pptx:value.pptx,previews:value.previews,slideCount:value.slideCount,expires:require('../timeout-policy.cjs').expiry('reporting.artifact'),stale:!!data.error};
  },
  async(db,op,out)=>{
   const r=await service.report(db,project,id,true),data=(await db.query('SELECT generation FROM pm_reporting.current_data WHERE project_id=$1',[project])).rows[0];
   if(String(r.revision)!==String(op.expected.r.revision)||String(data?.generation)!==String(op.expected.data.generation))throw operations.conflict('Data or draft changed; stale output was discarded');
   return out;
  });
 return {id:job.id,slideCount:job.slideCount,expiresAt:job.expires===null?null:new Date(job.expires).toISOString(),stale:job.stale};
 }finally{active--;}
}
async function get(pool,project,actor,id){return operations.completed(pool,project,actor,id);}
async function current(pool,job){const r=await service.inspect(pool,job.project,job.report),data=(await pool.query('SELECT generation FROM pm_reporting.current_data WHERE project_id=$1',[job.project])).rows[0];if(r.token!==job.designToken||String(r.revision)!==String(job.revision)||String(data?.generation)!==String(job.generation))throw operations.conflict('Data or design changed; prepare and review again');return job;}
module.exports={prepare,get,current,digest};

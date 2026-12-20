'use strict';

const {randomUUID}=require('node:crypto');
const {transaction,snapshot}=require('./iam/transaction.cjs');
const {authentication}=require('./iam/policy.cjs');
const {hash,append}=require('./iam/audit.cjs');
const manifest=require('./tool-setup-manifest.cjs');
const {measure,recommend}=require('./tool-setup-hardware.cjs');
const runtime=require('./tool-setup-runtime.cjs');
const {roles}=require('./agent-models.cjs');

const active=['queued','running'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const failure=(status,message,code)=>Object.assign(Error(message),{status,code});
const invalid=message=>failure(400,message);
const serialize=JSON.stringify;
const validObject=value=>value&&typeof value==='object'&&!Array.isArray(value);
const knownKeys=(item,keys)=>validObject(item)&&Object.keys(item).every(key=>keys.includes(key));
const statusQuery='SELECT * FROM iam.installation_setup WHERE id';

function selections(body){
 if(!Array.isArray(body.selections)||body.selections.length>manifest.tools.length||!Array.isArray(body.selectedModels)||body.selectedModels.length>20)
  throw invalid('Provide tool and model selections.');
 const ids=new Set();
 for(const choice of body.selections){
  const entry=manifest.byId.get(choice?.toolId);
  if(!knownKeys(choice,['toolId','mode','connectionId'])||!entry||entry.core||ids.has(choice.toolId)||!entry.supportedModes.includes(choice.mode))
   throw invalid('Select a supported tool mode once per tool.');
  ids.add(choice.toolId);
  if(choice.mode==='connect'){
   if(choice.connectionId!==null)throw failure(409,'No authorized Integration Manager reference is available for this tool.','connection_unavailable');
  }else if(choice.connectionId!==null)throw invalid('Managed tools do not accept connection references.');
 }
 const modelRoles=new Set();
 for(const item of body.selectedModels){
  if(!knownKeys(item,['toolId','model','role','download'])||item.toolId!=='ollama'||!ids.has('ollama')||
     typeof item.model!=='string'||!/^[a-z0-9][a-z0-9._-]{0,89}(:[a-z0-9][a-z0-9._-]{0,39})?$/i.test(item.model)||
     (item.role!=='embedding'&&!Object.hasOwn(roles,item.role))||modelRoles.has(item.role)||typeof item.download!=='boolean')
   throw invalid('Select an Ollama model and one supported role per selection.');
  modelRoles.add(item.role);
 }
}

function reported(body,prior){
 const value=body.reportedHardware;
 if(value===undefined)return prior;
 if(value===null)return null;
 if(!knownKeys(value,['cpu','ramBytes','diskFreeBytes','gpus']))throw invalid('Invalid reported hardware.');
 if(value.cpu!=null&&(typeof value.cpu==='string'?value.cpu.length>100:
  !Number.isFinite(value.cpu)||value.cpu<0||value.cpu>4096))throw invalid('Invalid reported CPU information.');
 for(const key of ['ramBytes','diskFreeBytes']){
  const number=value[key];
  if(number!=null&&(!Number.isSafeInteger(number)||number<0||number>1024**5))throw invalid('Invalid reported hardware capacity.');
 }
 if(value.gpus!==undefined&&(!Array.isArray(value.gpus)||value.gpus.length>8||value.gpus.some(gpu=>
  !knownKeys(gpu,['name','vramBytes','available'])||gpu.name!=null&&(typeof gpu.name!=='string'||gpu.name.length>100)||
  gpu.vramBytes!=null&&(!Number.isSafeInteger(gpu.vramBytes)||gpu.vramBytes<0||gpu.vramBytes>1024**4)||
  gpu.available!=null&&typeof gpu.available!=='boolean')))throw invalid('Invalid reported GPU information.');
 return value;
}

function jobView(job){
 return {jobId:job.id,status:job.status,canRetry:['failed','needs_reconciliation'].includes(job.status),
  canCancel:active.includes(job.status)&&!job.cancelled,
  steps:job.steps.map(({id,toolId,model,status,progressPercent,message})=>({id,toolId,model,status,progressPercent,message}))};
}
const receipt=job=>({jobId:job.id,status:job.status});
const findJob=async(db,id)=>(await db.query('SELECT * FROM iam.installation_setup_jobs WHERE id=$1',[id])).rows[0];

async function resource(db,row,workspaceId,canManage){
 const hardware=canManage?measure(row.reported_hardware):{status:'unknown',basis:'container',cpu:null,ramBytes:null,diskFreeBytes:null,gpus:[]};
 const jobs=canManage?(await db.query('SELECT * FROM iam.installation_setup_jobs ORDER BY created_at DESC LIMIT 10')).rows.map(jobView):[];
 const control=row.service_status.control||(canManage?await runtime.controlHealth():{status:'not_configured'});
 return {scopeId:row.scope_id,workspaceId,canManage,revision:row.revision,onboarding:{status:row.onboarding},
  tools:manifest.tools.map(tool=>({...tool,status:manifest.builtIn.has(tool.id)?'ready':'not_configured',
   ...(tool.id==='control'?control:row.service_status[tool.id])})),
  selections:(row.selections??manifest.defaults).map(selection=>canManage?selection:{...selection,connectionId:null}),
  models:{selected:canManage?row.models:[],recommendations:canManage?recommend(hardware,row.installed_models):[],installed:canManage?row.installed_models:[]},
  hardware,...(canManage&&row.reported_hardware?{reportedHardware:row.reported_hardware}:{}),jobs,settingsUrl:manifest.setupLink};
}

async function bodyOf(req){
 let raw='';
 for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>32768)throw failure(413,'Setup request is too large.');}
 try{return JSON.parse(raw);}catch{throw invalid('Invalid setup JSON.');}
}

function create({pool,origin,installation=true}){
 runtime.configure(pool);
 const host=new URL(origin).host;
 const engine=require('./tool-setup-worker.cjs').create({pool,runtime});
 if(installation){
  const timer=setInterval(()=>engine.runOne().catch(()=>console.error('Tool setup requires recovery.')),1500);
  timer.unref();
 }
 const fields={
  save:['expectedRevision','rootIds','selections','selectedModels','reportedHardware'],
  commission:['expectedRevision','toolId','key'],
  'bootstrap-credentials':['toolId'],
  apply:['expectedRevision','rootIds'],refresh:['reportedHardware','rootIds'],finish:['expectedRevision'],defer:[],skip:[],retry:[],cancel:[]
 };
 return async function handle(req,url,reply,context){
  const match=/^\/api\/tool-setup(?:\/(apply|refresh|finish|defer|skip|commission|bootstrap-credentials)|\/jobs\/([^/]+)(?:\/(retry|cancel))?)?$/.exec(url.pathname);
  if(!match)return false;
  if(!context)throw failure(401,'Sign in to Auto-PM.');
  if(req.headers.host!==host)throw failure(403,'Open the local Auto-PM installation to continue.');
  const [,action,jobId,jobAction]=match;
  if(jobId&&!uuid.test(jobId))throw failure(404,'Setup job not found.');
  const mutation=req.method==='POST';
  const operation=action||jobAction||'save';
  if(!installation&&mutation&&operation!=='save')
   throw failure(403,'Installation jobs require the local installer. Configure existing services in Settings or Integrations.');
  if(mutation&&jobId&&!jobAction||!mutation&&(req.method!=='GET'||action||jobAction))throw failure(405,'Unsupported setup method.');
  if(mutation&&(req.headers.origin!==origin||req.headers['content-type']?.split(';')[0]!=='application/json'))
   throw failure(403,'Same-origin JSON required.');
  const body=mutation?await bodyOf(req):null;
  if(mutation&&(!knownKeys(body,['requestKey',...fields[operation]])||
   typeof body.requestKey!=='string'||!/^[a-zA-Z0-9._:-]{1,128}$/.test(body.requestKey)))throw invalid('A valid setup request identity is required.');

  const result=await transaction(pool,async db=>{
   if(mutation)await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
   const identity=await snapshot(db,context.actorId,context.sessionId);
   if(authentication(identity,mutation))throw failure(401,'Sign in to Auto-PM.');
   const canManage=identity.assignments.some(assignment=>assignment.scope==='platform'&&assignment.role==='administrator');
   if(mutation&&!canManage)throw failure(403,'Installation administration is required.');
   const row=(await db.query(statusQuery+(mutation?' FOR UPDATE':''))).rows[0];
   if(!row)throw failure(409,'Create the first Auto-PM owner to configure this installation.');
   const workspaceId=canManage?row.workspace_id:
    identity.assignments.find(assignment=>assignment.workspaceId===row.workspace_id)?.workspaceId||
    identity.assignments.find(assignment=>assignment.workspaceId)?.workspaceId;
   if(!workspaceId)throw failure(403,'Authorized Workspace required.');
   if(!mutation){
    if(!jobId)return resource(db,row,workspaceId,canManage);
    if(!canManage)throw failure(403,'Installation administration is required to inspect setup jobs.');
    const job=await findJob(db,jobId);
    if(!job)throw failure(404,'Setup job not found.');
    return jobView(job);
   }
   const fingerprint=hash([operation,jobId??null,operation==='commission'?{...body,key:require('node:crypto').createHmac('sha256',process.env.INSTALLER_KEY).update(body.key||'').digest('hex')}:body]);
   const prior=(await db.query('SELECT fingerprint,job_id FROM iam.installation_setup_requests WHERE actor_id=$1 AND request_key=$2',[context.actorId,body.requestKey])).rows[0];
   if(prior){
    if(prior.fingerprint!==fingerprint)throw failure(409,'Use a new request key for changed input.','request_conflict');
    if(prior.job_id)return receipt(await findJob(db,prior.job_id));
    return resource(db,row,workspaceId,canManage);
   }
   if(fields[operation].includes('expectedRevision')&&body.expectedRevision!==row.revision)
    throw failure(409,'Setup changed. Reload Settings before resubmitting.','stale_revision');
   const scope=manifest.scope(body.rootIds);
   if(body.rootIds!==undefined&&!scope)throw invalid('Invalid setup scope.');
   let job;
   if(operation==='bootstrap-credentials'){
    if(!['openproject','outline','degoog'].includes(body.toolId))throw invalid('No bootstrap credential for this tool.');
    return runtime.control(body.toolId,'GET',true);
   }else if(operation==='commission'){
    if(!(row.selections??manifest.defaults).some(x=>x.toolId===body.toolId&&x.mode==='self_host')||!['n8n','openproject','outline'].includes(body.toolId))throw invalid('Select this managed tool first.');
    await require('./tool-setup-commissioning.cjs').save(db,body.toolId,body.key);
    await db.query('UPDATE iam.installation_setup SET service_status=service_status || $1::jsonb WHERE id',[serialize({[body.toolId]:{status:'ready',message:'Native API authentication verified. Project bindings remain separate.'}})]);
   }else if(operation==='save'){
    if(scope){
     if(!Array.isArray(body.selections))throw invalid('Provide tool selections.');
     body.selections=[...(row.selections??manifest.defaults).filter(item=>!scope.has(item.toolId)),
      ...body.selections.filter(item=>scope.has(item?.toolId))];
     if(!scope.has('ollama')){
      body.selectedModels=row.models;
      body.reportedHardware=row.reported_hardware;
     }
    }
    selections(body);
    const specifications=reported(body,row.reported_hardware);
    if((await db.query("SELECT 1 FROM iam.installation_setup_jobs WHERE status IN ('queued','running')")).rowCount)
     throw failure(409,'Wait for or cancel the current installation job before editing setup.','job_active');
    await db.query(`UPDATE iam.installation_setup SET revision=revision+1,selections=$1,models=$2,
     reported_hardware=$3,service_status=service_status - $4::text[] WHERE id`,
    [serialize(body.selections),serialize(body.selectedModels),specifications,manifest.tools.filter(tool=>{
     const mode=list=>list.find(item=>item.toolId===tool.id)?.mode;
     return mode(row.selections??manifest.defaults)!==mode(body.selections);
    }).map(tool=>tool.id)]);
   }else if(operation==='apply'){
    const steps=manifest.plan(row.selections??manifest.defaults,row.models,body.rootIds);
    if(scope&&!steps.length)throw invalid('Choose and save a tool first.');
    job=(await db.query(`SELECT * FROM iam.installation_setup_jobs WHERE status IN ('queued','running') LIMIT 1`)).rows[0];
    if(job&&(job.revision!==row.revision||serialize(job.steps.map(step=>step.id))!==serialize(steps.map(step=>step.id))))
     throw failure(409,'Wait for the active installation to finish.','job_active');
    if(!job){
     job=(await db.query('INSERT INTO iam.installation_setup_jobs(revision,steps) VALUES($1,$2) RETURNING *',[row.revision,serialize(steps)])).rows[0];
     const queued=Object.fromEntries(steps.filter(step=>!step.model).map(step=>[step.toolId,{status:'queued'}]));
     await db.query('UPDATE iam.installation_setup SET service_status=service_status || $1::jsonb WHERE id',[serialize(queued)]);
    }
   }else if(operation==='refresh'){
    const specifications=reported(body,row.reported_hardware);
    const choices=scope?body.rootIds.map(toolId=>({toolId,mode:'self_host'})):row.selections??manifest.defaults;
    const items=!scope||scope.has('ollama')?await runtime.listModels().catch(()=>row.installed_models):row.installed_models;
    const discovered={control:await runtime.controlHealth()};
    const steps=manifest.plan(choices,[]).filter(step=>!['queued','installing','connecting'].includes(row.service_status[step.toolId]?.status));
    await Promise.all(steps.map(async step=>{
     try{
      if(scope&&!row.service_status[step.toolId]&&['ddgs','degoog'].includes(step.toolId)){
       // Avoid an external search before the administrator approves initial setup.
       discovered[step.toolId]={status:'not_configured'};
       return;
      }
      await runtime.probe(step);discovered[step.toolId]={status:'ready'};}
     catch(error){
      const entry=manifest.byId.get(step.toolId);
      const installed=step.mode==='self_host'&&entry.commissioning&&
       await runtime.control(step.toolId,'GET').then(r=>['healthy','running'].includes(r.health)).catch(()=>false);
      discovered[step.toolId]={status:installed?'authentication_required':'not_configured',message:error.status===503?error.message:'The service could not be verified.'};}
    }));
    await db.query(`UPDATE iam.installation_setup SET reported_hardware=$1,installed_models=$2,
     service_status=service_status || $3::jsonb WHERE id`,
    [specifications,serialize(items),serialize(discovered)]);
   }else if(operation==='skip'||operation==='defer'){
    await db.query("UPDATE iam.installation_setup SET onboarding='skipped' WHERE id AND onboarding='needed'");
    if(operation==='skip')await engine.cancel(db);
   }else if(operation==='finish'){
    const steps=manifest.plan(row.selections??manifest.defaults,row.models);
    const checks=await Promise.allSettled(steps.map(step=>runtime.probe(step)));
    const missing=steps[checks.findIndex(check=>check.status==='rejected')];
    if(missing)throw failure(409,'Complete '+(missing.model||manifest.byId.get(missing.toolId).name)+' in Settings, or choose Skip.','setup_not_ready');
    await db.query("UPDATE iam.installation_setup SET onboarding='finished' WHERE id");
   }else{
    job=await findJob(db,jobId);
    if(!job)throw failure(404,'Setup job not found.');
    if(operation==='retry'){
     if(job.revision!==row.revision)throw failure(409,'Setup changed. Apply the current selections.','stale_revision');
     if(!['failed','needs_reconciliation'].includes(job.status))throw failure(409,'This job cannot be retried.');
     const steps=job.steps.map(step=>step.status==='ready'?step:{...step,status:'queued',progressPercent:null,message:undefined});
     await db.query("UPDATE iam.installation_setup_jobs SET status='queued',steps=$2,cancelled=false WHERE id=$1",[job.id,serialize(steps)]);
    }else await engine.cancel(db,job.id);
    job=await findJob(db,job.id);
   }
   await db.query('INSERT INTO iam.installation_setup_requests(actor_id,request_key,fingerprint,job_id) VALUES($1,$2,$3,$4)',
    [context.actorId,body.requestKey,fingerprint,job?.id??null]);
   await append(db,{actorId:context.actorId,workspaceId,operation:'installation.tools.'+operation,decision:'succeeded',correlationId:randomUUID()});
   return job?receipt(job):resource(db,(await db.query(statusQuery)).rows[0],workspaceId,canManage);
  });
  if(result.onboarding)result.installationEnabled=installation;
  reply(200,result);
  return true;
 };
}

module.exports={create};

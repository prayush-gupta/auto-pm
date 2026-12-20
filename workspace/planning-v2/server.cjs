const iamContext=require('../iam/context.cjs'),iamRuntime=require('../iam/runtime.cjs');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
require('../timeout-network.cjs').installFetch();
const {Pool}=require('../database-pool.cjs');
const auth=require('../access.cjs'),engine=require('./engine.cjs'),prompts=require('./prompts.cjs'),publication=require('./publication.cjs');
const pool=iamContext.scopedPool(new Pool(process.env.AUTO_PM_IAM_MODE==='enforce'&&process.env.IAM_APPLICATION_DATABASE_URL?{connectionString:process.env.IAM_APPLICATION_DATABASE_URL,max:8,connectionTimeoutMillis:require("./../timeout-policy.cjs").value("workspace.planning-v2.server.connectionTimeoutMillis.1",4000)}:{host:process.env.PGHOST||'postgres',database:process.env.PGDATABASE||'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD,max:8}),{servicePool:new Pool({host:process.env.PGHOST||'postgres',database:process.env.PGDATABASE||'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD,max:4})});
let workerHandle=null;
let enabled=process.env.AUTO_PM_PROPOSAL_ENABLED==='1';
const publicationEnabled=process.env.AUTO_PM_PROPOSAL_PUBLICATION==='1';
const editor=process.env.AUTO_PM_PROMPT_EDITOR==='1';
async function body(req){if(req.iamBody!==undefined)return req.iamBody;let data='';for await(const chunk of req){data+=chunk;if(Buffer.byteLength(data)>2e6)throw Error('Request too large');}return data?JSON.parse(data):{};}
const reply=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
async function background(id){
 const saved=await engine.run(pool,id);if(saved.state==='complete')return;
 await require('./durable-dispatch.cjs').enqueue(pool,saved,iamContext.storage.getStore()?.context?.actorId||'planning');
}
async function workflow(r){const operation=(await pool.query("SELECT id,state,heartbeat_at FROM pm_workspace.lifecycle_operations WHERE project=$1 AND kind='planning-execute' AND input->>'planningRunId'=$2 AND state IN ('queued','running') ORDER BY dispatch_after DESC LIMIT 1",[r.project,r.id])).rows[0];const control=(await pool.query('SELECT state FROM pm_workspace.execution_controls WHERE project=$1',[r.project])).rows[0];return require('./workflow-contract.cjs').projectStatus({operation,control,attempt:{...r,status:r.state==='complete'?(r.approval?'approved':'awaiting_approval'):r.state}});}
function startWorker(){return require('./durable-dispatch.cjs').worker(pool,engine.execute,{
 context:fn=>iamContext.storage.run({service:true},fn),
 onError:error=>console.error('Durable planning execution:',error.code||error.message)
});}
const server=require('../timeout-network.cjs').watchServer(http.createServer(require('../timeout-policy.cjs').serverOptions(),async function handlePlanning(req,res){
 let db;
 if(await iamRuntime.intercept(req,res,pool,()=>handlePlanning(req,res)))return;
 try{
  const url=new URL(req.url,'http://localhost'),route=url.pathname;
  if(route==='/health'||route==='/ready'){const health=require('./durable-dispatch.cjs').workerHealth(workerHandle,enabled);return reply(res,route==='/ready'&&!health.ready?503:200,{...health,release:require('../release-identity.cjs').view(),enabled,editor,publicationEnabled,automation:health.ready?'running':health.worker.state});}
  if(route==='/'||route==='/app.js'){res.writeHead(200,{'Content-Type':route==='/'?'text/html':'application/javascript','Cache-Control':'no-store'});return res.end(fs.readFileSync(path.join(__dirname,route==='/'?'index.html':'app.js')));}
  if(!route.startsWith('/api/'))return reply(res,404,{error:'Unknown route'});
  if(req.method==='POST'&&(!req.headers.origin||req.headers.origin!==((req.headers['x-forwarded-proto']==='https'?'https://':'http://')+req.headers.host)||!req.headers['content-type']?.startsWith('application/json')))return reply(res,403,{error:'Same-origin JSON required'});
  const input=req.method==='POST'?await body(req):{},identity=await auth.access(pool,req);
  if(route==='/api/login'){await auth.login(pool,input,res);return reply(res,200,{ok:true});}
  if(route==='/api/session')return reply(res,200,identity);
  if(!identity.allowed)return reply(res,401,{error:'Sign in required'});
  identity.login ||= 'local operator';
  if(route==='/api/settings/users'&&req.method==='POST'){if(!identity.admin)return reply(res,403,{error:'Admin required'});await auth.configure(pool,input,identity);return reply(res,200,{ok:true});}
  if(route==='/api/prompts')return reply(res,200,{prompts:await prompts.list(pool),editor,contracts:require('./contracts.cjs').schemas});
  if(route==='/api/snapshots')return reply(res,200,(await pool.query("SELECT id,project,stage,snapshot,created_at FROM pm_proposal.runs WHERE NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC LIMIT 50")).rows);
  const promptRoute=route.match(/^\/api\/prompts\/(epics|stories|merge|consolidate|workDedup|masterStories|sliceStories|sliceQuality|sliceDrafts|sliceCoverage|storyDependencies|storyCategories|system-[a-f0-9]{16})(?:\/(history|test))?$/);
  if(promptRoute){
   if(req.method==='GET'&&promptRoute[2]==='history')return reply(res,200,(await pool.query('SELECT * FROM pm_proposal.prompts WHERE key=$1 ORDER BY version DESC',[promptRoute[1]])).rows);
   if(!identity.admin)return reply(res,403,{error:'Admin required'});
   if(!editor)return reply(res,403,{error:'Prompt editor not enabled until acceptance'});
   if(promptRoute[2]==='test'){
    if(prompts.defaults[promptRoute[1]]?.legacy)throw Error('Legacy prompt sample testing requires its workflow input contract; that workflow remains stopped');
    prompts.check(input.text);const snapshot={prompts:{[promptRoute[1]]:{text:input.text}},config:engine.configuration(),model:process.env.AUTO_PM_PROPOSAL_MODEL||'gemma4:12b-16k'};
    return reply(res,200,{output:await engine.infer(snapshot,promptRoute[1],input.sample),publication:false});
   }
   db=await pool.connect();await db.query('BEGIN');const saved=await prompts.save(db,promptRoute[1],input.restore?prompts.defaults[promptRoute[1]].text:input.text,identity.login,input.version);await db.query('COMMIT');return reply(res,200,saved);
  }
  if(route==='/api/features')return reply(res,200,(await pool.query("SELECT id,name FROM pm_workspace.features WHERE content->>'planningAcceptanceTest' IS DISTINCT FROM 'true' ORDER BY name")).rows);
  if(route==='/api/runs'&&req.method==='GET'){
   const runs=(await pool.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC",[url.searchParams.get('project')])).rows;
   for(const r of runs){r.workflow=await workflow(r);try{await engine.fresh(pool,r);r.stale=false;}catch(error){r.stale=true;r.staleReason=error.message;}}return reply(res,200,runs);
  }
  if(req.method==='POST'&&!enabled)return reply(res,503,{error:'New planning path disabled; review only'});
  if(route==='/api/runs'&&req.method==='POST'){
   if(!['epics','consolidation','stories'].includes(input.stage))throw Error('Unknown stage');db=await pool.connect();await db.query('BEGIN');const r=await engine.start(db,input.project,input.stage,input.epicId,input.parentId?{id:input.parentId,revision:input.parentRevision}:undefined,{promptActor:identity.userId||identity.login});
   if(input.requestKey){const fingerprint=require('../planning-modes.cjs').hash({stage:input.stage,epicId:input.epicId||null,parentId:input.parentId||null,parentRevision:input.parentRevision||null});const registered=await db.query("INSERT INTO pm_proposal.request_keys(project,request_key,payload_hash,run_id) VALUES($1,$2,$3,$4) ON CONFLICT(project,request_key) DO UPDATE SET request_key=excluded.request_key WHERE pm_proposal.request_keys.payload_hash=excluded.payload_hash RETURNING run_id",[input.project,input.requestKey,fingerprint,r.id]);if(!registered.rowCount)throw Error('Request key reused with different planning inputs');if(registered.rows[0].run_id!==r.id)throw Error('Request key already belongs to another planning revision');}
   await db.query('COMMIT');return reply(res,202,r);
  }
  const runRoute=route.match(/^\/api\/runs\/([a-f0-9-]{36})(?:\/(resume|approve|edit|review|revise|resolve-amendment|approve-all-stories|publication-status|preview|publish|reconcile|plan-stories))?$/);
  if(runRoute){
   const id=runRoute[1],action=runRoute[2];
   if(req.method==='GET'&&action==='publication-status')return reply(res,200,await require('./publication-status.cjs').status(pool,id));
   if(req.method==='GET'&&action==='approve-all-stories')return reply(res,200,await require('./bulk-story-review.cjs').preview(pool,id));
   if(req.method==='GET'){const r=await engine.run(pool,id);r.workflow=await workflow(r);try{await engine.fresh(pool,r);r.stale=false;}catch(error){r.stale=true;r.staleReason=error.message;}if(r.stage==='stories'){try{r.deliveryValidation=(await require('./verified-plan.cjs').load(pool,r.parent)).validation;}catch(error){r.deliveryValidation={executable:false,findings:[{question:error.message,action:'Reload the current project plan.'}]};}}r.receipts=await require('./publication-status.cjs').receipts(pool,r);return reply(res,200,r);}
   if(['publish','reconcile'].includes(action)&&!publicationEnabled)return reply(res,403,{error:'OpenProject publication is disabled. Review story plans first.'});
   if(action==='plan-stories'){const saved=await engine.run(pool,id);if(saved.output?.pipeline==='work-first-v1')return reply(res,200,{runs:(await require('./verified-plan.cjs').load(pool,id)).plans});const parent=await engine.run(pool,id);await engine.fresh(pool,parent);if(parent.stage!=='consolidation'||parent.approval?.revision!==parent.revision)throw Error('Approve the consolidated structure first');const runs=[];for(const epic of parent.output.epics){const existing=(await pool.query("SELECT * FROM pm_proposal.runs WHERE parent=$1 AND stage='stories' AND snapshot->>'parentRevision'=$2 AND snapshot->'epic'->>'id'=$3 ORDER BY created_at DESC LIMIT 1",[id,parent.revision,epic.id])).rows[0];if(existing){runs.push(existing);continue;}const r=await engine.start(pool,parent.project,'stories',epic.id);runs.push(r);background(r.id);}return reply(res,202,{runs});}
   if(action==='resume'){await background(id);return reply(res,202,{id});}
   db=await pool.connect();
   if(action==='reconcile'){await db.query('BEGIN');const result=await require('./publication-reconcile.cjs').verify(db,id,input,identity.login);await db.query('COMMIT');return reply(res,200,result);}
   if(action==='resolve-amendment'){await db.query('BEGIN');const result=await require('./amendments.cjs').resolve(db,id,input,identity.login);await db.query('COMMIT');return reply(res,200,result);}
   if(action==='revise'){await db.query('BEGIN');const result=await require('./plan-review.cjs').requestChanges(db,id,input,identity.login);await db.query('COMMIT');await background(result.id);return reply(res,202,result);}
   if(action==='approve-all-stories'){if((await engine.run(db,id)).output?.pipeline==='work-first-v1')throw Error('Approve the complete plan from the plan review.');if(!identity.login||identity.login==='local operator')return reply(res,401,{error:'Sign in to approve stories'});await db.query('BEGIN');const result=await require('./bulk-story-review.cjs').approveAll(db,id,input,identity.login);await db.query('COMMIT');return reply(res,200,result);}
   if(action==='review'){if(!identity.login||identity.login==='local operator')return reply(res,401,{error:'Sign in to review stories'});await db.query('BEGIN');const r=await require('./story-review.cjs').review(db,id,input,identity.login);await db.query('COMMIT');return reply(res,200,r);}
   if(action==='approve'){await db.query('BEGIN');const r=await engine.approve(db,id,input.revision,identity.login,input.acceptUncertainty===true,input.acknowledgeQualityFindings===true);await db.query('COMMIT');return reply(res,200,r);}
   if(action==='edit'){await db.query('BEGIN');const r=await engine.edit(db,id,input.revision,input.output);await db.query('COMMIT');return reply(res,200,r);}
   if(['preview','publish'].includes(action)&&input.revision&&(await engine.run(db,id)).revision!==input.revision)throw Error('STALE: story plan changed. Reload the publication preview.');
   if(action==='preview')return reply(res,200,await publication.preview(db,id));
   if(action==='publish')return reply(res,200,await publication.publish(db,id));
  }
  reply(res,404,{error:'Unknown route'});
 }catch(error){if(db)await db.query('ROLLBACK').catch(()=>{});reply(res,400,{error:error.message});}finally{db?.release();}
}));
(async()=>{if(process.env.AUTO_PM_IAM_MODE==='enforce')await iamRuntime.initialize(pool);if(enabled)workerHandle=startWorker();server.listen(Number(process.env.PORT||8780),'0.0.0.0');})().catch(error=>{if(process.env.IAM_STARTUP_DIAGNOSTICS==='1')console.error(error.stack);console.error('Planning startup refused: managed IAM configuration unavailable');process.exit(1);});

'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const {Pool}=require('../database-pool.cjs');
const {storage,RAW}=require('./context.cjs'),sessions=require('./session.cjs');
const {snapshot,transaction}=require('./transaction.cjs'),{evaluate}=require('./policy.cjs');
const {classify}=require('./routes.cjs'),audit=require('./audit.cjs');
const {createAdmin}=require('./admin.cjs'),{createHandler}=require('./http.cjs');
let configured,initializing;
function gatesApproved(env){
 if(env.IAM_REQUIRE_LEGACY_GATES!=='1'||env.AUTO_PM_IAM_ENVIRONMENT==='isolated')return;
 const envelope=JSON.parse(fs.readFileSync(env.AUTO_PM_IAM_GATE_APPROVALS,'utf8'));
 if(!crypto.verify('sha256',Buffer.from(envelope.payload),fs.readFileSync(env.AUTO_PM_IAM_GATE_PUBLIC_KEY),Buffer.from(envelope.signature,'base64url')))throw Error('Invalid production gate signature');
 const approval=JSON.parse(envelope.payload);
 const maximumAge=require('../timeout-policy.cjs').get('security.productionGates');
 const issuedAt=Date.parse(approval.issuedAt),expiresAt=Date.parse(approval.expiresAt);
 if(!approval.humanReviewer||!['G1','G2','G3','G4'].every(g=>approval.gates?.[g]===true)||!Number.isFinite(expiresAt)||expiresAt<=Date.now()||Number.isFinite(issuedAt)&&(issuedAt>Date.now()||Date.now()-issuedAt>=maximumAge))throw Error('Required production gates pending');
}
async function validateControl(pool,{isolated=false,nativeAuthentication=false}={}){
 const role=(await pool.query(`SELECT r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb,r.rolreplication,s.rolsuper AS session_super,s.rolbypassrls AS session_bypass,s.rolcreaterole AS session_createrole,s.rolcreatedb AS session_createdb,s.rolreplication AS session_replication,pg_has_role(session_user,(SELECT datdba FROM pg_database WHERE datname=current_database()),'MEMBER') AS owns_database,pg_has_role(current_user,'iam_provisioner','USAGE') AS provisioner,
  EXISTS(SELECT 1 FROM pg_roles service WHERE service.rolname IN ('autopm_p3_reviewer','autopm_p3_agent','autopm_model_broker') AND (pg_has_role(current_user,service.oid,'MEMBER') OR pg_has_role(session_user,service.oid,'MEMBER'))) AS legacy_service,has_schema_privilege(current_user,'pm_workspace','USAGE') AS schema_usage,
  has_column_privilege(current_user,'pm_workspace.users','hash','SELECT') AS secret_read,
  has_table_privilege(current_user,'pm_workspace.features','UPDATE') AS project_write,
  has_table_privilege(current_user,'iam.audit_events','DELETE') AS audit_delete FROM pg_roles r JOIN pg_roles s ON s.rolname=session_user WHERE r.rolname=current_user`)).rows[0];
 if(!isolated&&(!role||role.rolsuper||role.rolbypassrls||role.session_super||role.session_bypass||role.rolcreaterole||role.rolcreatedb||role.rolreplication||role.session_createrole||role.session_createdb||role.session_replication||role.owns_database||!role.provisioner||role.legacy_service||!role.schema_usage||(!nativeAuthentication&&role.secret_read)||role.project_write||role.audit_delete))throw Error('Separated least-privilege IAM control identity required');
 return role;
}
async function validateContent(pool,{role='iam_application',isolated=false}={}){
 if(!['iam_application','iam_worker'].includes(role))throw Error('Unknown content runtime role');
 const identity=(await pool.query(`SELECT r.rolsuper,r.rolbypassrls,r.rolcreaterole,r.rolcreatedb,r.rolreplication,s.rolsuper AS session_super,s.rolbypassrls AS session_bypass,s.rolcreaterole AS session_createrole,s.rolcreatedb AS session_createdb,s.rolreplication AS session_replication,pg_has_role(session_user,(SELECT datdba FROM pg_database WHERE datname=current_database()),'MEMBER') AS owns_database,
  pg_has_role(current_user,$1,'USAGE') AS assigned,(pg_has_role(current_user,'iam_provisioner','MEMBER') OR pg_has_role(session_user,'iam_provisioner','MEMBER')) AS control,
  EXISTS(SELECT 1 FROM pg_roles service WHERE service.rolname IN ('autopm_p3_reviewer','autopm_p3_agent','autopm_model_broker') AND (pg_has_role(current_user,service.oid,'MEMBER') OR pg_has_role(session_user,service.oid,'MEMBER'))) AS legacy_service,has_column_privilege(current_user,'pm_workspace.users','hash','SELECT') AS secret_read,
  has_schema_privilege(current_user,'iam','USAGE') AS schema_usage FROM pg_roles r JOIN pg_roles s ON s.rolname=session_user WHERE r.rolname=current_user`,[role])).rows[0];
 if(!isolated&&(!identity||identity.rolsuper||identity.rolbypassrls||identity.session_super||identity.session_bypass||identity.rolcreaterole||identity.rolcreatedb||identity.rolreplication||identity.session_createrole||identity.session_createdb||identity.session_replication||identity.owns_database||!identity.assigned||identity.control||identity.legacy_service||identity.secret_read||!identity.schema_usage))throw Error('Separated least-privilege content runtime identity required');
 const required=require('./relation-manifest.json').map(row=>row.relation);
 const relations=(await pool.query(`SELECT n.nspname||'.'||c.relname AS name,c.relkind,c.relrowsecurity,c.relforcerowsecurity,c.reloptions,pg_has_role(session_user,c.relowner,'MEMBER') AS owns_relation
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname||'.'||c.relname=ANY($1::text[])`,[required])).rows;
 if(relations.length!==required.length||relations.some(row=>(!isolated&&row.owns_relation)||(row.name==='journey.review_queue'?
  row.relkind!=='v'||!row.reloptions?.includes('security_invoker=true')||!row.reloptions?.includes('security_barrier=true'):
  !['r','p'].includes(row.relkind)||!row.relrowsecurity||!row.relforcerowsecurity)))throw Error('Complete forced-RLS application baseline required');
 return identity;
}
async function initialize(pool,env=process.env){
 if(configured)return configured;if(initializing)return initializing;
 initializing=(async()=>{
  gatesApproved(env);
  const origin=new URL(env.IAM_PUBLIC_ORIGIN);
  const localInstallation=env.AUTO_PM_INSTALLATION_SETUP==='1'&&env.IAM_AUTHENTICATION==='native'&&require('./first-owner.cjs').loopback(origin);
  if(!['http:','https:'].includes(origin.protocol)||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/'||env.IAM_PUBLIC_ORIGIN!==origin.origin||origin.protocol!=='https:'&&env.AUTO_PM_IAM_ENVIRONMENT!=='isolated'&&!localInstallation)throw Error('Canonical secure IAM public origin required');
  const raw=pool[RAW]||pool;
  if(env.AUTO_PM_IAM_ENVIRONMENT==='isolated'&&!/^iam_(test|restore_test)$/.test((await raw.query('SELECT current_database() AS name')).rows[0].name))throw Error('Isolated mode requires a disposable IAM database');
  await validateContent(raw,{isolated:env.AUTO_PM_IAM_ENVIRONMENT==='isolated'});
  const control=env.IAM_CONTROL_DATABASE_URL?new Pool({connectionString:env.IAM_CONTROL_DATABASE_URL,max:4,connectionTimeoutMillis:require("./../timeout-policy.cjs").value("workspace.iam.runtime.connectionTimeoutMillis.1",4000)}):raw;
  if(control===raw&&env.AUTO_PM_IAM_ENVIRONMENT!=='isolated')throw Error('Separate IAM provisioning runtime identity required');
  await validateControl(control,{isolated:env.AUTO_PM_IAM_ENVIRONMENT==='isolated',nativeAuthentication:env.IAM_AUTHENTICATION==='native'});
  const integrations=require('../integrations/index.cjs').createRuntime(control,env);
  if(env.IAM_AUTHENTICATION==='native'){
   configured=require('./native.cjs').createRuntime({pool:control,env});
   configured.integrations=integrations;
   require('../research-worker.cjs').start(control,integrations);
   configured.folderRag=require('../folder-rag-http.cjs').managed({pool:control,refreshProvider:configured.refreshProvider,origin:env.IAM_PUBLIC_ORIGIN,integrations});
   if(localInstallation){
    configured.firstOwner=require('./first-owner.cjs').create({pool:control,origin:origin.origin});
   }
   if(localInstallation||origin.protocol==='https:'){
    // The local HTTPS proxy may operate the installer after first-owner setup.
    const localProxy=env.AUTO_PM_INSTALLATION_SETUP==='1'&&origin.protocol==='https:'&&
     ['localhost','127.0.0.1','[::1]'].includes(origin.hostname);
    configured.toolSetup=require('../tool-setup.cjs').create({pool:control,origin:origin.origin,installation:localInstallation||localProxy});
   }
   return configured;
  }
  const {secretStore}=require('./secrets.cjs');const key=fs.readFileSync(env.IAM_ENCRYPTION_KEY_FILE);const secrets=secretStore(key);
  const providerFetch=require('./provider-transport.cjs').createTransport({origin:env.IAM_PROVIDER_BASE_URL,proxyHost:env.IAM_PROVIDER_PROXY_HOST});
  const {createAuthentik}=require('./authentik.cjs'),adapter=createAuthentik({baseUrl:env.IAM_PROVIDER_BASE_URL,issuer:env.IAM_OIDC_ISSUER,apiToken:fs.readFileSync(env.IAM_PROVIDER_API_TOKEN_FILE,'utf8').trim(),
   clientId:env.IAM_OIDC_CLIENT_ID,clientSecret:fs.readFileSync(env.IAM_OIDC_CLIENT_SECRET_FILE,'utf8').trim(),qualifiedVersion:env.IAM_PROVIDER_QUALIFIED_VERSION,fetch:providerFetch});
  const refreshProvider=(db,previous,context)=>sessions.refresh(db,previous,context,{verifyAccountSession:adapter.verifyAccountSession,refreshTokens:tokens=>provider.refreshTokens(tokens),secrets});
  const provider=await require('./oidc.cjs').createProvider({issuer:env.IAM_OIDC_ISSUER,clientId:env.IAM_OIDC_CLIENT_ID,clientSecret:fs.readFileSync(env.IAM_OIDC_CLIENT_SECRET_FILE,'utf8').trim(),redirectUri:env.IAM_PUBLIC_ORIGIN+'/api/iam/callback',pool:control,secrets,verifyAccountSession:adapter.verifyAccountSession,audit:audit.append,fetchImpl:providerFetch});
  const nativeBindings=require('./configuration.cjs').bindings(env,{pool,ownershipPool:control});
  let executionAuthority;
  if(env.IAM_SIGNING_KEY_DIRECTORY){
   const ring=require('./keys.cjs').keyring({pool:control,directory:env.IAM_SIGNING_KEY_DIRECTORY,secrets});
   await ring.issuerKey(); // Validate existing protected key custody; never create keys at startup.
   executionAuthority={issuerKey:()=>ring.issuerKey(),resolveKey:kid=>ring.resolve(kid),resolveResource:async(db,{projectId,resourceId})=>{
    const rows=(await db.query('SELECT kind FROM iam.resource_responsibilities WHERE project_id=$1 AND resource_id=$2',[projectId,resourceId])).rows;
    if(rows.length!==1)throw Object.assign(Error('Managed resource responsibility denied'),{code:'IAM_DENIED'});
    return require('./resources.cjs').load(db,projectId,rows[0].kind,resourceId);
   }};
  }
  const application=executionAuthority?require('./application.cjs').createApplication({pool:control,promptPool:pool,executionAuthority,refreshProvider,...nativeBindings,operations:env.IAM_TRACKER_INSTANCE?(()=>{const journey=require('./journey.cjs').createJourney({trackerInstance:env.IAM_TRACKER_INSTANCE});return {'requirements.edit':journey.outline,'approval.submit':journey.outline};})():{}}):null;
  let checkpointWorker;
  const checkpointSettings=['IAM_CHECKPOINT_DESTINATION','IAM_CHECKPOINT_SIGNING_KEY_FILE','IAM_CHECKPOINT_RECEIPT_PUBLIC_KEY_FILE','IAM_CHECKPOINT_SPOOL_DIRECTORY'];
  if(checkpointSettings.some(key=>env[key])){
   if(!checkpointSettings.every(key=>env[key]))throw Error('Complete independent checkpoint delivery configuration required');
   if(new URL(env.IAM_CHECKPOINT_DESTINATION).protocol!=='https:')throw Error('Independent checkpoint TLS destination required');
   checkpointWorker=require('./checkpoint-worker.cjs').createWorker({pool:control,directory:env.IAM_CHECKPOINT_SPOOL_DIRECTORY,privateKey:fs.readFileSync(env.IAM_CHECKPOINT_SIGNING_KEY_FILE,'utf8'),receiptPublicKey:fs.readFileSync(env.IAM_CHECKPOINT_RECEIPT_PUBLIC_KEY_FILE,'utf8'),url:env.IAM_CHECKPOINT_DESTINATION});
  }
  const admin=createAdmin({pool:control,refreshProvider,executionAuthority,adapters:nativeBindings.adapters,managedLifecycle:true,checkpointStatus:()=>checkpointWorker?.status()||{status:'unconfigured'},verifyLifecycleTarget:async(db,target)=>{const link=(await db.query('SELECT subject FROM iam.provider_links WHERE user_id=$1 AND issuer=$2',[target.identity_id,env.IAM_OIDC_ISSUER])).rows[0];if(!link)throw Error('Verified provider mapping required');if(['suspended','deactivated'].includes(target.lifecycle))await adapter.activate(link.subject);const current=await adapter.observe(link.subject);if(!current||current.subject!==link.subject)throw Error('Provider identity unavailable');await db.query('UPDATE iam.provider_links SET enabled=$3,verified_at=now() WHERE user_id=$1 AND issuer=$2',[target.identity_id,env.IAM_OIDC_ISSUER,current.enabled]);}}),http=createHandler({origin:env.IAM_PUBLIC_ORIGIN,pool:control,admin,provider,audit:audit.append});
  const intelligence=env.AUTO_PM_IAM_INTELLIGENCE==='1'?require('../intelligence/runtime.cjs').createRuntime({pool:control,refreshProvider,executionAuthority,env}):null;
  const lifecycleWorker=require('./managed-lifecycle.cjs').createWorker({pool:control,provider:adapter,issuer:env.IAM_OIDC_ISSUER});
  const provisioningWorker=require('./provisioning.cjs').createWorker({pool:control,adapters:nativeBindings.adapters,refreshProvider});
  let lifecycleBusy=false;const lifecycleTimer=setInterval(async()=>{if(lifecycleBusy)return;lifecycleBusy=true;try{await lifecycleWorker.runOne();await provisioningWorker.runOne();}catch{console.error('Managed identity worker unavailable');}finally{lifecycleBusy=false;}},5000);lifecycleTimer.unref();
  if(checkpointWorker){
   let checkpointBusy=false;const checkpointTimer=setInterval(async()=>{if(checkpointBusy)return;checkpointBusy=true;try{await checkpointWorker.runOne();}catch{console.error('Independent audit checkpoint delivery unavailable');}finally{checkpointBusy=false;}},60000);checkpointTimer.unref();
  }
  const folderRag=require('../folder-rag-http.cjs').managed({pool:control,refreshProvider,origin:env.IAM_PUBLIC_ORIGIN,integrations});
  configured={control,admin,http,refreshProvider,intelligence,integrations,folderRag,application,lifecycleWorker,provisioningWorker,checkpointWorker};return configured;
 })().catch(error=>{initializing=null;throw error;});return initializing;
}
async function intercept(req,res,pool,run){
 if(process.env.AUTO_PM_IAM_MODE!=='enforce'||storage.getStore())return false;
 const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
 try{
  const config=await initialize(pool),url=new URL(req.url,process.env.IAM_PUBLIC_ORIGIN);
  if(await config.firstOwner?.(req,url,reply))return true;
  if(config.nativeAuthentication&&!config.firstOwner&&url.pathname==='/api/setup/status'&&req.method==='GET'){
   reply(200,{firstOwnerRequired:false});return true;
  }
  if(process.env.IAM_REDIRECT_LOCAL_HTTP==='1'&&req.method==='GET'&&['/','/iam','/iam/','/api/iam/login'].includes(url.pathname)&&req.headers.host!==new URL(process.env.IAM_PUBLIC_ORIGIN).host){res.writeHead(302,{Location:process.env.IAM_PUBLIC_ORIGIN+url.pathname+url.search,'Cache-Control':'no-store'});res.end();return true;}
  if(config.nativeAuthentication&&url.pathname==='/api/login'&&req.method==='POST'){
   if(req.headers.origin!==process.env.IAM_PUBLIC_ORIGIN||req.headers['content-type']?.split(';')[0]!=='application/json'){reply(403,{error:'Same-origin JSON required'});return true;}
   let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>65536)throw Object.assign(Error('Request too large'),{status:413});}
   reply(200,await config.login(req,res,JSON.parse(raw||'{}')));return true;
  }
  if(await config.application?.http(req,res))return true;
  if(url.pathname==='/api/logout'){const original=req.url;try{req.url='/api/iam/logout';await config.http(req,res);return true;}finally{req.url=original;}}
  if(await config.http(req,res))return true;
  if(!url.pathname.startsWith('/api/'))return false;
  // Existing service entry points retain their own credential checks. This does
  // not bypass a user route; normal APIs always resolve the managed session.
  if(url.pathname.startsWith('/api/internal/')||url.pathname.startsWith('/api/runner-')){await storage.run({service:true},run);return true;}
  if(url.pathname==='/api/intelligence/tools'&&config.intelligence?.toolHttp){const original=req.url;try{req.url='/v1/tools';await config.intelligence.toolHttp(req,res);return true;}finally{req.url=original;}}
  const context=await sessions.resolve(config.control,req);
  if(context&&!config.nativeAuthentication)await config.admin.prepare(context);
  if(url.pathname==='/api/session'){
   const identity=context?await config.admin.session(context):null;
   reply(200,identity?.allowed?{...identity,publicOrigins:require('../public-origins.cjs')(process.env)}:identity||{allowed:false,admin:false,managed:true,nativeAuthentication:!!config.nativeAuthentication,loginUrl:config.nativeAuthentication?'/':'/api/iam/login'});return true;}
  if(await config.toolSetup?.(req,url,reply,context))return true;
  if(!context){reply(401,{error:'Sign in required',login:'/api/iam/login'});return true;}
  if(url.pathname==='/api/integrations/catalog'&&req.method==='GET'){
   const identity=await config.admin.session(context);
   if(!identity.allowed||!identity.admin){reply(403,{error:'Platform administration required.'});return true;}
   const catalog=config.integrations?.providers;
   if(!catalog){reply(503,{error:'Check installation credential storage.'});return true;}
   reply(200,{providers:catalog.descriptors,missing:catalog.missing});return true;
  }
  const retryScope='session:'+context.sessionId;
  if(url.pathname==='/api/session/model-retries'){
   const recovery=require('../model-retry.cjs');
   if(req.method==='GET'){reply(200,{calls:recovery.observe(retryScope)});return true;}
   if(req.method!=='POST'||req.headers.origin!==process.env.IAM_PUBLIC_ORIGIN||req.headers['content-type']!=='application/json'){
    reply(403,{error:'Same-origin JSON required'});return true;
   }
   const decision=await require('../request-bounds.cjs').input(req,2000000);
   if(decision.mode==='estimate'){reply(200,await recovery.estimate(retryScope,null,decision));return true;}
   recovery.decide(retryScope,{},decision);
   reply(200,{ok:true});return true;
  }
  if(url.pathname.startsWith('/api/folder-rag/'))return require('../model-retry.cjs').withScope(retryScope,()=>config.folderRag.http(req,res,context));
  if(url.pathname==='/api/intelligence'||url.pathname.startsWith('/api/intelligence/')){
   if(!config.intelligence){reply(503,{error:'Project intelligence is not configured'});return true;}
   return require('../model-retry.cjs').withScope(retryScope,()=>config.intelligence.http(req,res,context));
  }
  if(url.pathname==='/api/login'||url.pathname==='/api/logout'){reply(403,{error:'Use the managed identity sign-in or sign-out route'});return true;}
  if(url.pathname==='/api/features'&&req.method==='GET'){
   if(url.searchParams.get('reporting')==='1'){
    const state=await transaction(config.control,async db=>{const s=await snapshot(db,context.actorId,context.sessionId);s.session=await config.refreshProvider(db,s.session,context);return s;});
    const projects=(await config.control.query('SELECT id,id AS "featureId",parent_project_id AS "projectId",name,workspace_id FROM pm_workspace.features WHERE workspace_id IS NOT NULL')).rows;
    reply(200,projects.filter(p=>evaluate(state,{operation:'reporting.use',scope:{projectId:p.id,workspaceId:p.workspace_id},interfaceAction:true}).allowed));return true;
   }
   reply(200,await config.admin.features(context));return true;
  }
  let body={};if(!['GET','HEAD'].includes(req.method)){
   if(req.headers.origin!==process.env.IAM_PUBLIC_ORIGIN||req.headers['content-type']?.split(';')[0]!=='application/json'){reply(403,{error:'Same-origin JSON required'});return true;}
   let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>(url.pathname.endsWith('/apikeys')?120000:2000000))throw Error('Request too large');}body=raw?JSON.parse(raw):{};req.iamBody=body;
  }
  const hierarchy=await config.admin.hierarchy(context,req.method,url.pathname,body,config.integrations);
  if(hierarchy!==undefined){
   if(hierarchy.featureIds&&url.pathname==='/api/projects'&&req.method==='POST'){
    for(const [index,id] of hierarchy.featureIds.entries()){
     await config.folderRag.service.folder({id,name:body.featureSets[index].trim()});
    }
   }
   if(hierarchy.featureId&&req.method==='POST'&&url.pathname.endsWith('/features')){
    await config.folderRag.service.folder({id:hierarchy.featureId,name:body.name.trim()});
   }
   reply(req.method==='POST'&&(/^\/api\/projects$|\/features$/.test(url.pathname))?201:200,hierarchy);return true;
  }
  const integrationModule=require('../integrations/index.cjs');
  const integrationManager={manager:config.integrations,async authorize(action,scope,connection,selected){
   const authorityPool=connection?{connect:async()=>({query:connection.query.bind(connection),release(){}})}:config.control;
   const state=await transaction(authorityPool,async db=>{
    const s=await snapshot(db,context.actorId,context.sessionId);
    s.session=await config.refreshProvider(db,s.session,context);return s;
   });
   const projectScope={projectId:scope.featureId,workspaceId:scope.workspaceId};
   const operation={approve:'approval.decide',read:'content.view',configure:'integrations.manage',publish:'artifacts.publish',execute:'development.execute'}[action];
   if(!operation||!evaluate(state,{operation,scope:projectScope,interfaceAction:true}).allowed)
    throw integrationModule.denied();
   if(action==='configure'&&!evaluate(state,{operation:'content.view',scope:projectScope,interfaceAction:true}).allowed)
    throw integrationModule.denied();
   if(action==='configure'&&['executor.opencode','executor.codex','executor.claude-code','executor.antigravity'].includes(selected?.providerId)){
    const {rows:[row]}=await connection.query("SELECT content#>'{settings,agentModels,develop}' AS model FROM pm_workspace.features WHERE id=$1",
     [scope.featureId]);
    return {verification:true,worktree:'/work',job:{model:typeof row?.model==='string'?row.model:row?.model?.model,
     key_id:row?.model?.key_id,policy:{allowed_providers:['ollama'],cloud_authorized:false}}};
   }
   return true;
  }};
  const parentResearch=url.pathname.match(/^\/api\/projects\/([0-9a-f-]{36})\/research$/);
  if(parentResearch){
   const project=(await config.control.query('SELECT id,name,guidance,workspace_id FROM pm_workspace.projects WHERE id=$1 AND archived_at IS NULL',[parentResearch[1]])).rows[0];
   const check=async(_operation,connection)=>transaction(connection?{
    connect:async()=>({query:connection.query.bind(connection),release(){}})
   }:config.control,async db=>{
    const state=await snapshot(db,context.actorId,context.sessionId);
    state.session=await config.refreshProvider(db,state.session,context);
    return project&&evaluate(state,{operation:'projects.create',scope:{workspaceId:project.workspace_id},interfaceAction:true}).allowed;
   });
   if(!await check()){reply(403,{error:'Project guidance access required.'});return true;}
   const result=await storage.run({context,request:{operation:'projects.create'}},()=>require('../context-research.cjs').handle({
    control:config.control,project,actor:context.actorId,check,method:req.method,body,
    auth:{manager:config.integrations.projectResearch(project.id),authorize:async(action,scope,db)=>action==='read'&&scope.projectId===project.id&&await check('projects.create',db)}}));
   reply(200,result);return true;
  }
  if(/^\/api\/features\/[0-9a-f-]{36}\/research$/.test(url.pathname)){
   req.researchAccess={control:config.control,check:async operation=>transaction(config.control,async db=>{
    const state=await snapshot(db,context.actorId,context.sessionId);
    state.session=await config.refreshProvider(db,state.session,context);
    const scope=(await db.query('SELECT id AS "projectId",workspace_id AS "workspaceId" FROM pm_workspace.features WHERE id=$1',[url.pathname.split('/')[3]])).rows[0];
    return scope&&evaluate(state,{operation,scope,interfaceAction:true}).allowed;
   })};
  }
  const route=classify(req.method,url,body);
  if(route.integrationManager&&route.operation){
   const featureId=route.projectId;
   const managerReply=async(status,data)=>{
    if(req.method==='POST'){
     const record=(await config.control.query('SELECT workspace_id FROM pm_workspace.features WHERE id=$1',[featureId])).rows[0];
     await transaction(config.control,db=>audit.append(db,{actorId:context.actorId,workspaceId:record?.workspace_id,
      projectId:record?featureId:undefined,operation:'integrations.manage',decision:status<400?'succeeded':'failed',
      correlationId:crypto.randomUUID(),payload:{action:['save','verify','disable','researchSettings','executorSettings'].includes(body.action)?body.action:'invalid'}}));
    }
    return reply(status,data);
   };
   const resolveDesign=(scope,bundleHash,options)=>require('./transaction.cjs').authorized(pool[RAW]||pool,context,
    {operation:'content.view',scope:{projectId:scope.featureId,workspaceId:scope.workspaceId},interfaceAction:true},
    db=>integrationModule.resolveSavedDesign(db,scope,bundleHash,undefined,options),{refreshProvider:config.refreshProvider});
   return integrationModule.http({...integrationManager,featureId,method:req.method,body,query:url.searchParams,reply:managerReply,resolveDesign});
  }
  if(route.gateway||route.legacyAdministration||!route.operation){reply(403,{error:'Operation requires a scoped managed authorization route'});return true;}
  if(route.runId)route.projectId=(await config.control.query('SELECT project FROM pm_proposal.runs WHERE id=$1',[route.runId])).rows[0]?.project;
  const project=route.projectId?(await config.control.query(`SELECT f.id,f.workspace_id,f.state,f.parent_project_id,
   COALESCE(f.content->'archived'='true'::jsonb,false) AS archived,c.archived_at AS parent_archived_at,
   pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,c.tracker_project_id) AS tracker_project_id FROM pm_workspace.features f LEFT JOIN pm_workspace.projects c
   ON c.id=f.parent_project_id WHERE f.id=$1`,[route.projectId])).rows[0]:null;
  if(route.projectId&&(!project||!project.workspace_id)){reply(403,{error:'Project scope unavailable'});return true;}
  if(project&&url.pathname.endsWith('/resume')&&['publishing','structure_review'].includes(project.state))route.operation='artifacts.publish';
  if(project&&url.pathname.endsWith('/live-desk/retry-application')){const original=(await config.control.query('SELECT kind FROM pm_live.commands WHERE project_id=$1 AND id=$2',[project.id,body.failed_command_id])).rows[0];route.operation=['approve','reject','request_changes'].includes(original?.kind)?'approval.decide':original?.kind==='answer'?'clarification.functional.answer':'execution.control';}
  const request={interfaceAction:true,operation:route.operation,readOnly:route.readOnly===true,scope:project?{projectId:project.id,workspaceId:project.workspace_id}:undefined,version:body.version??body.revision};

  const state=await transaction(config.control,async db=>{const state=await snapshot(db,context.actorId,context.sessionId);state.session=await config.refreshProvider(db,state.session,context);return state;});
  if(url.pathname==='/api/features/'+route.projectId+'/changes'&&req.method==='POST'&&['service','agent'].includes(state.identity?.type)){
   reply(403,{error:'A human decision is required.'});return true;
  }
  const decision=evaluate(state,request);
  if(!decision.allowed){await transaction(config.control,db=>audit.append(db,{actorId:context.actorId,workspaceId:request.scope?.workspaceId,projectId:request.scope?.projectId,operation:request.operation,decision:'denied',correlationId:crypto.randomUUID(),payload:{reasonCode:decision.reason}}));reply(403,{error:decision.reason==='step_up_required'?'Verify administrator sign-in to perform this action.':'Access denied',code:decision.reason,login:decision.reason==='step_up_required'?'/api/iam/login?step_up=1':undefined});return true;}
  if(project){
   if(body.parentProjectId!==undefined&&body.parentProjectId!==project.parent_project_id){reply(404,{error:'Feature unavailable in this Project.'});return true;}
   if(!['GET','HEAD'].includes(req.method)&&(project.parent_archived_at||project.archived)&&
      !(!project.parent_archived_at&&url.pathname.endsWith('/unarchive'))&&
      !(url.pathname.endsWith('/execution-control')&&['pause','abort','stop'].includes(body.action))){
    reply(409,{error:'Feature or parent Project is archived.'});return true;
   }
   // The installed native tracker is authoritative only without a project
   // connection. A disabled or ambiguous connection must never fall through.
   if(route.operation==='reporting.use'&&req.method==='POST'&&project.tracker_project_id&&
      require('../tracker-transport.cjs').enabled()&&/\/reports\/(sync|daily|operations\/[^/]+\/retry)$/.test(url.pathname)){
    const configured=await config.control.query("SELECT 1 FROM iam.integration_connections WHERE project_id=$1 AND provider_id='tracking.openproject' LIMIT 1",[project.parent_project_id]);
    if(project.parent_project_id&&!configured.rows.length)request.nativeReportingTracker=Number(project.tracker_project_id);
   }
   req.featureScope={featureId:project.id,projectId:project.parent_project_id,trackerProjectId:project.tracker_project_id,archived:project.archived||Boolean(project.parent_archived_at)};
  }
  if(/\/reports(?:\/|$)/.test(url.pathname)&&body.action==='import'){
   const source=(await config.control.query('SELECT id,workspace_id FROM pm_workspace.features WHERE id=$1',[body.sourceProject])).rows[0];
   const sourceRequest={interfaceAction:true,operation:'reporting.use',scope:{projectId:source?.id,workspaceId:source?.workspace_id}};
   if(!source||!evaluate(state,sourceRequest).allowed){reply(403,{error:'Source project membership required'});return true;}
   req.reportingSourceScope=sourceRequest.scope;
  }
  const login=(await config.control.query('SELECT login FROM pm_workspace.users WHERE identity_id=$1',[context.actorId])).rows[0]?.login;
  const identity={allowed:true,login,userId:context.actorId,admin:state.assignments.some(a=>a.role==='administrator'&&a.scope==='platform')};
  if(request.operation==='documents.generate'&&url.pathname.endsWith('/uxdeliverydesign'))
   identity.designGrant={assignment:decision.assignmentId,version:state.identity.version,feature:project.id,
    parent:project.parent_project_id,workspace:project.workspace_id};
  // Content runtime has no authority-table write grants. Provider observations
  // are committed through the separate control identity before scoped SQL runs.
  const refreshRead=async(db,session)=>{const current=await transaction(config.control,control=>config.refreshProvider(control,session,context));state.session=current;return current;};
  const isStream=/\/(stream|dashboard-stream)$/.test(url.pathname);
  let guard;
  if(isStream){
   guard=require('./revocation.cjs').guardStream({check:async()=>{
    const current=await transaction(config.control,async db=>{const s=await snapshot(db,context.actorId,context.sessionId);s.session=await config.refreshProvider(db,s.session,context);return s;});
    state.session=current.session;return evaluate(current,request).allowed;
   },terminate:()=>res.end()});
   res.once('close',()=>guard.close());
  }
  const correlationId=crypto.randomUUID();
  const event={actorId:context.actorId,workspaceId:request.scope?.workspaceId,projectId:request.scope?.projectId,resource:route.resourceId,operation:request.operation,correlationId,payload:{status:'direct'}};
  if(url.pathname==='/api/settings/cleanup'){
   await require('../session-cleanup.cjs').cleanup({pool:config.control,identity,managed:true,method:req.method,body,reply,
    audit:(db,action)=>audit.append(db,{...event,decision:'succeeded',payload:{status:'expired_session_'+action}})});
   return true;
  }
  if(config.nativeAuthentication&&['GET','HEAD'].includes(req.method)){await storage.run({context,request,identity,integrationManager,trustedState:state,service:!route.userScoped&&['integrations.manage','workflows.manage'].includes(request.operation)},run);return true;}
  await transaction(config.control,db=>audit.append(db,{...event,decision:'started'}));
  try{await storage.run({context,request,identity,integrationManager,refreshProvider:config.nativeAuthentication?undefined:refreshRead,trustedState:config.nativeAuthentication?state:undefined,service:!route.userScoped&&['integrations.manage','workflows.manage'].includes(request.operation)},run);await transaction(config.control,db=>audit.append(db,{...event,decision:res.statusCode<400?'succeeded':'failed'}));}
  catch(error){await transaction(config.control,db=>audit.append(db,{...event,decision:'failed'}));throw error;}return true;
 }catch(error){if(!res.headersSent)reply(error.status||503,{error:error.status?error.message:'Authoritative access service unavailable',code:error.status?error.code:undefined});else res.end();return true;}
}
async function automated({actorId,projectId,resource,operation,decision}){
 if(!configured||!actorId)return;
 await transaction(configured.control,async db=>{const project=(await db.query('SELECT workspace_id FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];await audit.append(db,{actorId,workspaceId:project?.workspace_id,projectId,resource,operation,decision,correlationId:crypto.randomUUID(),payload:{status:'automated'}});});
}
// Internal grooming already verifies the exact Feature and work package before source lookup.
const sourceControl=()=>storage.getStore()?.service?configured?.control:undefined;
async function auditMembers(actor,project){
 const candidates=(await configured.control.query(`SELECT f.id,p.shared_foundation_feature_id FROM pm_workspace.features f
 JOIN pm_workspace.projects p ON p.id=f.parent_project_id WHERE p.id=$1 AND p.archived_at IS NULL
 AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb ORDER BY f.id`,[project])).rows;
 for(const f of candidates)if(!(await auditAuthority(actor,f.id)))throw Error('Project audit requires review access to all active Features');
 return {features:candidates.map(f=>f.id),foundation:candidates[0]?.shared_foundation_feature_id};
}
async function auditAuthority(actor,feature){
 if(!configured||!actor)return null;
 return transaction(configured.control,async db=>{
  const p=(await db.query(`SELECT f.workspace_id,f.parent_project_id,r.repository_id FROM pm_workspace.features f
   JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
   LEFT JOIN pm_workspace.project_repositories r ON r.project=p.id AND r.repository_id=f.content#>>'{settings,repositoryId}'
   WHERE f.id=$1 AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb AND p.archived_at IS NULL`,[feature])).rows[0];
  if(!p||!require('./policy.cjs').permitsAudit(await snapshot(db,actor,null),{projectId:feature,workspaceId:p.workspace_id}))return null;
  if(fs.existsSync(require('node:path').join(__dirname,'../integrations/executor-policy.cjs'))){
   p.executorPolicy=await require('../integrations/executor-policy.cjs').read(db,{projectId:p.parent_project_id,featureId:feature});
  }
  p.guidance=await require('../effective-guidance.cjs').loadGuidance(db,{id:feature,parent_project_id:p.parent_project_id});
  return p;
 });
}
module.exports={auditMembers,auditAuthority,sourceControl,automated,initialize,intercept,gatesApproved,validateControl,validateContent,integrations:()=>configured?.integrations};

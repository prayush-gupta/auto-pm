'use strict';
const routing=require('../executor-policy.cjs');
const {randomUUID,createHash}=require('node:crypto');
const {baseUrl,transport}=require('./transport.cjs');
const {github}=require('../tracking-docs/github.cjs');
const {fail,reject}=require('../tracking-docs/common.cjs');
const {registry}=require('./registry.cjs');
const openProject='tracking.openproject';
async function mappedDestination(db,projectId,featureId){
 const {rows:[row]}=await db.query(`SELECT pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,p.tracker_project_id) AS destination
  FROM pm_workspace.features f JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
  WHERE p.id=$1 AND f.id=$2 AND p.archived_at IS NULL AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb`,[projectId,featureId]);
 if(!Number.isSafeInteger(Number(row?.destination))||Number(row.destination)<1)
  reject('DESTINATION_REQUIRED','Set a default in Project Settings or an override in Feature Settings.');
 return String(row.destination);
}
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const mutations=new Set(['createWork','updateWork','setRelations','addComment','transitionWork','createDocument','updateDocument','startRun','publishRun','cancelRun','resumeRun']);
const creates=new Set(['createWork','createDocument']);
const receiptKeys=['changes','failureCategory','activity','elapsedSeconds','input_tokens','output_tokens','cached_input_tokens','reportedCostUsd','executorVersion','requestedModel','externalId','revision','url','sessionId','branch','commitSha','prId','headSha','providerOperationId'];
function hash(value){
 const stable=JSON.stringify(value,(_,item)=>{
  if(!item||typeof item!=='object'||Array.isArray(item))return item;
  return Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]]));
 });
 return createHash('sha256').update(stable).digest('hex');
}
function text(value,limit=1000){
 if(typeof value!=='string'||value.length>limit||/[\u0000-\u001f]/.test(value))reject('INVALID_FIELD','Enter a valid integration field.');
 return value.trim();
}
function publicReceipt(value){
 return Object.fromEntries(receiptKeys.filter(key=>value?.[key]!=null).map(key=>[key,text(String(value[key]),2048)]));
}
const metadata=row=>({connectionId:row.id,providerId:row.provider_id,label:row.label,baseUrl:row.base_url,
 config:row.config,credentialRef:row.has_credential?'configured':null,status:row.status,resources:row.resources,check:row.check_result});
const observations=new Set(['getRun','getResult']);
function executionIdentity(authority,providerId){
 const {job,scope}=authority;
 return [providerId,scope,job,authority.work,authority.worktree,authority.branch,authority.githubRepository];
}
const inspection={
 git:[['rev-parse','--show-toplevel'],['symbolic-ref','--quiet','--short','HEAD'],
  ['rev-parse','--verify','HEAD^{commit}'],['status','--porcelain','--untracked-files=all']],
 opencode:[['--version'],['run','--help'],['models','ollama','--pure'],['models','--standalone']],
 codex:[['--version'],['exec','--help'],['login','status']],
 claude:[['--version'],['--help'],['auth','status']],
 antigravity:[['--version'],['--help'],['usage','--json']]
};
function createManager({pool,secrets,bundles,fetcher,githubBinding,runLocal,independentSessions,timeoutMs=30000}){
 const providers=registry(bundles);
 const one=async(db,sql,args)=>(await db.query(sql,args)).rows[0];
 const parentOnly=Symbol('project research');
 async function scope(db,{featureId,projectId,workspaceId,[parentOnly]:parent}){
  if(parent){
   const row=await one(db,'SELECT id AS "projectId",workspace_id AS "workspaceId" FROM pm_workspace.projects WHERE id=$1 AND archived_at IS NULL',[projectId]);
   if(!row)reject('PROJECT_REQUIRED','Select an active Project.');
   return {...row,[parentOnly]:true};
  }
  if(!UUID.test(featureId||''))reject('FEATURE_REQUIRED','Select a Feature in an active Project.');
  const row=await one(db,`SELECT f.id AS "featureId",p.id AS "projectId",p.workspace_id AS "workspaceId"
   FROM pm_workspace.features f JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
   WHERE f.id=$1 AND p.archived_at IS NULL AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb`,[featureId]);
  if(!row||(projectId&&projectId!==row.projectId)||(workspaceId&&workspaceId!==row.workspaceId))
   reject('FEATURE_SCOPE','Feature unavailable in this Project.');
  return row;
 }
 async function list(hint,authorize){
  const verified=await scope(pool,hint);
  if(!await authorize('read',verified))reject('ACCESS_DENIED','Integration access denied.');
  const {rows}=await pool.query(`SELECT c.id,c.provider_id,c.label,c.base_url,c.config,c.status,c.sealed IS NOT NULL AS has_credential,
   c.check_result,b.resources FROM iam.integration_bindings b JOIN iam.integration_connections c
   ON c.project_id=b.project_id AND c.id=b.connection_id WHERE b.project_id=$1 AND b.feature_id=$2 ORDER BY c.label,c.id`,
  [verified.projectId,verified.featureId]);
  return {execution:await routing.read(pool,verified),providers:providers.descriptors,missing:providers.missing,connections:rows.map(metadata),scope:verified};
 }
 async function load(db,scope,connectionId,forUpdate=false){
  if(!UUID.test(connectionId||''))reject('CONNECTION_REQUIRED','Select an integration connection.');
  if(scope[parentOnly]){
   const row=await one(db,`SELECT *,config->'projectResources' AS resources FROM iam.integration_connections
    WHERE project_id=$1 AND id=$2 AND config ? 'projectResources' AND provider_id IN ('research.gemini','research.tavily') AND status='verified'`,[scope.projectId,connectionId]);
   if(!row)reject('CONNECTION_SCOPE','Verify the research connection for this Project.');
   return row;
  }
  const row=await one(db,`SELECT c.*,c.sealed IS NOT NULL AS has_credential,b.resources FROM iam.integration_bindings b
   JOIN iam.integration_connections c ON c.id=b.connection_id AND c.project_id=b.project_id
   WHERE b.project_id=$1 AND b.feature_id=$2 AND b.connection_id=$3`+(forUpdate?' FOR UPDATE OF c':''),
  [scope.projectId,scope.featureId,connectionId]);
  if(!row)reject('CONNECTION_SCOPE','This integration is unavailable to the selected Feature.');
  return row;
 }
 async function currentExecution(hint,{attemptId,connectionId,requestKey,job,mode,publication,executor}){
  if(!UUID.test(attemptId??'')||!UUID.test(connectionId??'')||typeof requestKey!=='string')return false;
  const verified=await scope(pool,hint);
  const row=await load(pool,verified,connectionId);
  if(row.status!=='verified'||!row.provider_id.startsWith('executor.')||
     executor!==row.provider_id.slice(9).replace('claude-code','claude'))return false;
  const retained=await one(pool,`SELECT f.content,o.receipt FROM iam.integration_operations o
   JOIN pm_workspace.features f ON f.id=o.feature_id
   WHERE o.id=$1 AND o.project_id=$2 AND o.feature_id=$3 AND o.connection_id=$4 AND o.request_key=$5`,
   [attemptId,verified.projectId,verified.featureId,connectionId,requestKey]);
  const intent=retained?.content?.jobs?.[requestKey];
  const approval=retained?.content?.approvals?.[intent?.gate1];
  if(!retained||mode!=='inspect'&&retained.receipt?.providerOperationId!==attemptId||intent?.integration?.connectionId!==connectionId||
     approval?.status!=='approved'||hash(intent.job)!==hash(job)||approval.repository_id!==job?.repository?.repository_id||
     approval.base_sha!==job.repository.base_sha||approval.base_branch!==job.repository.base_branch||
     approval.branch!==job.inputs?.job_branch||approval.wp!==job.work_package?.id||
     hash(approval.criteria)!==hash(job.work_package.acceptance_criteria))return false;
  if(mode==='launch'){
   const policy=await routing.read(pool,verified);
   if(policy.strategy==='blocked'||policy.strategy==='local'&&row.provider_id!=='executor.opencode'||
      policy.strategy==='hosted'&&row.provider_id==='executor.opencode')return false;
  }
  if(mode==='publish'&&(!publication?.headSha||publication.headSha!==retained.receipt?.commitSha||
    publication.headSha!==intent.integration.publication||publication.repository!==intent.integration.githubRepository))return false;
  if(job.correlation?.integration_work)
   return require('../work-identity.cjs').ownsWorkRepository(pool,verified,job);
  await require('../../project-hierarchy.cjs').assertRunnerOwnership(pool,verified.featureId,
   job.work_package.project_id,[job.repository.repository_id]);
  return true;
 }
 async function change(hint,body,authorize){
  const db=await pool.connect();
  let transaction=false;
  try{
   const verified=await scope(db,hint);
   if(!await authorize('configure',verified,db))reject('ACCESS_DENIED','Integration access denied.');
   await db.query('BEGIN');transaction=true;
   if(body.action==='executorSettings'){
    const result=await routing.save(db,'feature/'+verified.projectId+'/'+verified.featureId,body.settings);
    await db.query('COMMIT');return result;
   }
   const previous=body.connectionId?await load(db,verified,body.connectionId,true):null;
   if((previous?.provider_id||body.providerId)===openProject&&body.action!=='disable')
    reject('PROJECT_MANAGED','Manage OpenProject credentials in the project Integrations Manager.');
   if(previous?.config?.projectResources)reject('PROJECT_MANAGED','Manage this shared connection in its Project.');
   const result=await save(db,verified,body,previous);
   await db.query('COMMIT');return result;
  }catch(error){if(transaction)await db.query('ROLLBACK');throw error;}finally{db.release();}
 }
 // Only endpoint and account fields belong to a platform probe. Destinations,
 // repository ownership and execution authority are always scoped elsewhere.
 function platformDescriptor(d){
  return d.transport==='http'&&['tracking','docs','research'].includes(d.dimension);
 }
 function platformField(f){
  return f.secret||f.type==='password'||['baseUrl','account'].includes(f.name);
 }
 async function probe(db,row){
  const adapter=providers.adapters.get(row.provider_id);
  if(!adapter||!platformDescriptor(adapter.descriptor)||row.status==='disabled')
   reject('PROBE_UNAVAILABLE','Select an enabled HTTP service.');
  const signal=AbortSignal.timeout(Math.min(timeoutMs,8000));
  const connection=metadata(row);
  const credential=row.sealed?secrets.open(row.sealed,'integration:'+(row.project_id||'platform')+':'+row.id+':'+row.provider_id):{};
  const network=transport(connection,credential,signal,fetcher);
  const context={connection,configurationCheck:true,signal,scope:{},
   authorize:async action=>{if(action!=='read')reject('ACCESS_DENIED','Read-only probe.');return true;},
   request:args=>network.request(args)};
  let verified=false;
  let status='Service unavailable. Check endpoint, DNS and TLS.';
  try{
   const result=await adapter.perform('probe',{resource:{}},context);
   if(result.state==='succeeded'&&result.data?.reachable!==false){verified=true;status=row.project_id?(row.provider_id.startsWith('research.')?'Authenticated.':row.provider_id===openProject?'Authenticated. Destination mapping is separate.':'Service available. Verify the feature destination separately.'):'Service available. Project authorization required.';}
   else if(result.error?.code==='ACCESS_DENIED')status='Authentication required. Check the provider account and token.';
  }catch{}
  // Never persist raw provider responses, URLs, exceptions or credentials.
  const check={message:status,checkedAt:new Date().toISOString()};
  // An endpoint test cannot authorize a project destination.
  if(row.project_id&&!row.provider_id.startsWith('research.'))return check;
  if(row.project_id)await db.query('UPDATE iam.integration_connections SET status=$3,check_result=$4 WHERE id=$1 AND project_id=$2',[row.id,row.project_id,verified?'verified':'error',check]);
  else await db.query('UPDATE iam.integration_connections SET check_result=$2 WHERE id=$1 AND project_id IS NULL',[row.id,check]);
  return check;
 }
 async function projectConnections(db,projectId){
  const {rows}=await db.query(`SELECT id,provider_id,label,base_url,config,status,sealed IS NOT NULL AS has_credential,
   check_result,config->'projectResources' AS resources FROM iam.integration_connections
   WHERE project_id IS NOT DISTINCT FROM $1 AND config ? 'projectResources' ORDER BY label,id`,[projectId]);
  const descriptors=projectId?providers.descriptors:providers.descriptors.filter(platformDescriptor)
   .map(d=>({...d,fields:d.fields.filter(platformField),operations:['probe']}));
  const limits=await require('../../research-ledger.cjs').policy(db,{projectId});
  return {execution:await routing.read(db,{projectId}),providers:descriptors,missing:providers.missing,connections:rows.map(metadata),research:projectId?limits.current:limits.platform};
 }
 async function configureProject(db,projectId,body){
  if(body.action==='executorSettings')return routing.save(db,projectId?'project/'+projectId:'platform',body.settings);
  if(body.action==='researchSettings'){
   const settings=require('../../research-ledger.cjs').validate(body.settings);
   await db.query("SELECT pg_advisory_xact_lock(hashtextextended('research-spend',0))");
   await db.query('INSERT INTO iam.research_policy VALUES($1,$2) ON CONFLICT(scope) DO UPDATE SET settings=excluded.settings',[projectId||'platform',settings]);
   return {saved:true};
  }
  const previous=body.connectionId&&UUID.test(body.connectionId)?await one(db,`SELECT *,config->'projectResources' AS resources
   FROM iam.integration_connections WHERE id=$1 AND project_id IS NOT DISTINCT FROM $2 AND config ? 'projectResources' FOR UPDATE`,[body.connectionId,projectId]):null;
  if(body.connectionId&&!previous)reject('CONNECTION_SCOPE','Select a connection from this Project.');
  if(body.action==='probe'&&previous)return probe(db,previous);
  if(body.action==='bind'&&projectId){
   if(!previous||previous.status==='disabled')reject('CONNECTION_REQUIRED','Select an enabled Project connection.');
   const resources={...previous.resources};
   if(previous.provider_id===openProject){
    resources.project=await mappedDestination(db,projectId,body.featureId);
   }
   await db.query(`INSERT INTO iam.integration_bindings(project_id,connection_id,feature_id,resources)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[projectId,previous.id,body.featureId,resources]);
   return {connectionId:previous.id,status:previous.status};
  }
  return save(db,{projectId},body,previous);
 }
 async function save(db,verified,body,previous){
   if(body.action==='disable'){
    if(!previous)reject('CONNECTION_REQUIRED','Select an integration connection.');
    await db.query("UPDATE iam.integration_connections SET status='disabled',revision=revision+1 WHERE id=$1",[previous.id]);
    return {status:'disabled'};
   }
   if(!['save','testConnection'].includes(body.action))reject('INVALID_ACTION','Select a supported Manager action.');
   const provider=providers.adapters.get(previous?.provider_id||body.providerId);
   if(!provider)reject('PROVIDER_UNAVAILABLE','This provider is unavailable.');
   const descriptor=provider.descriptor;
   const config={},resources={},credentials={};
   if(!verified.projectId){
    if(!platformDescriptor(descriptor))reject('UNSUPPORTED','Select a platform service.');
    config.platform=true;
   }
   const supplied=body.fields||{};
   if(descriptor.id===openProject){
    if(Object.hasOwn(supplied,'project'))reject('MAPPING_SEPARATE','Manage the destination in Project Settings or Feature Settings.');
    // Preserve legacy stored metadata during credential rotation. Never use it to route new bindings.
    if(previous?.resources?.project)resources.project=previous.resources.project;
   }
   let endpoint=supplied.baseUrl||previous?.base_url;
   for(const field of descriptor.fields){
    if(field.name==='baseUrl'||(!verified.projectId&&!platformField(field)))continue;
    if(field.secret||field.type==='password'){
     const value=supplied[field.name];
     if(value)credentials[field.name]=text(value,6000);
     if(field.required&&!value&&!previous?.sealed)reject('CREDENTIAL_REQUIRED','Enter the provider credential.');
    }else{
     const target=field.name==='account'?config:resources;
     const candidate=supplied[field.name]??(field.name==='account'?previous?.config[field.name]:previous?.resources[field.name]);
     if(field.required&&!candidate&&!(previous&&descriptor.id==='docs.outline'&&field.name==='collection'&&!previous.resources?.collection))reject('FIELD_REQUIRED','Complete the required provider fields.');
     if(candidate!==undefined)target[field.name]=text(candidate,5000);
    }
   }
   if(descriptor.transport==='http')endpoint=baseUrl(descriptor.id,endpoint);
   else endpoint=endpoint?baseUrl(descriptor.id,endpoint):'';
   const connectionId=previous?.id||randomUUID();
   const additive=new Set(descriptor.fields.filter(field=>field.additive).map(field=>field.name));
   if(!verified.featureId)config.projectResources=resources;
   const resourcesChanged=previous&&hash(resources)!==hash(previous.resources);
   const changedDestination=resourcesChanged&&Object.keys({...previous.resources,...resources}).some(key=>
    resources[key]!==previous.resources[key]&&(!additive.has(key)||Object.hasOwn(previous.resources,key)));
   if(previous&&(endpoint!==previous.base_url||changedDestination||hash(config)!==hash(previous.config)))
    reject('BINDING_IMMUTABLE','Create a new connection to change the service or destination.');
   if(!verified.projectId&&!endpoint.startsWith('https://'))reject('TLS_REQUIRED','Use a trusted HTTPS provider endpoint.');
   const aad='integration:'+(verified.projectId||'platform')+':'+connectionId+':'+descriptor.id;
   if(body.action==='testConnection'){
    if(descriptor.transport!=='http')reject('PROBE_UNAVAILABLE','Verify this executor from its saved feature connection.');
    const connection={providerId:descriptor.id,baseUrl:endpoint,config,resources,connectionId};
    const signal=AbortSignal.timeout(Math.min(timeoutMs,8000));
    const network=transport(connection,{...(previous?.sealed?secrets.open(previous.sealed,aad):{}),...credentials},signal,fetcher);
    const context={connection,configurationCheck:true,signal,scope:verified,
     authorize:async action=>{if(action!=='read')reject('ACCESS_DENIED','Read-only connection test.');return true;},
     request:args=>network.request(args)};
    try{
     const result=await provider.perform('probe',{resource:resources},context);
     if(result.state==='succeeded'&&result.data?.reachable!==false)return {ok:true};
    }catch{}
    reject('TEST_FAILED','Connection failed. Check the address, credentials and permissions.');
   }
   const sealed=Object.keys(credentials).length?secrets.seal({...previous?.sealed&&secrets.open(previous.sealed,aad),...credentials},aad):previous?.sealed||null;
   const label=text(body.label||previous?.label||descriptor.label,120);
   await db.query(`INSERT INTO iam.integration_connections(id,project_id,provider_id,label,base_url,config,sealed)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET label=excluded.label,sealed=excluded.sealed,
    status='configured',check_result=NULL,revision=iam.integration_connections.revision+1`,
   [connectionId,verified.projectId,descriptor.id,label,endpoint,config,sealed]);
   if(!verified.featureId)return {connectionId,status:'configured'};
   if(!previous)await db.query('INSERT INTO iam.integration_bindings(project_id,connection_id,feature_id,resources) VALUES($1,$2,$3,$4)',
    [verified.projectId,connectionId,verified.featureId,resources]);
   else if(resourcesChanged)await db.query('UPDATE iam.integration_bindings SET resources=$4 WHERE project_id=$1 AND connection_id=$2 AND feature_id=$3',
    [verified.projectId,connectionId,verified.featureId,resources]);
   return {connectionId,status:'configured'};
 }
 async function perform(hint,connectionId,operation,input,{authorize,requestKey,signal,configure=false,resolveDesign}){
  const db=await pool.connect();
  let locked=false,op,write=false;
  try{
   const verified=await scope(db,hint);
   const row=await load(db,verified,connectionId);
   if(row.status==='disabled')reject('CONNECTION_DISABLED','The integration connection is disabled.');
   if(row.provider_id===openProject&&operation!=='probe'){
    const destination=await mappedDestination(db,verified.projectId,verified.featureId);
    if(destination!==String(row.resources.project)){
     if(!configure)reject('BINDING_CHANGED','Verify the current feature destination before using this connection.');
     row.resources={...row.resources,project:destination};
    }
   }
   const provider=providers.adapters.get(row.provider_id);
   if(!provider?.descriptor.operations.includes(operation))return fail('UNSUPPORTED','This operation is unavailable.',false,'unsupported');
   if(configure&&operation!=='validateResource')reject('INVALID_ACTION','Configuration only verifies the selected resource.');
   write=mutations.has(operation);
   const executor=provider.descriptor.dimension==='executor';
   const action=configure?'configure':write?(executor?(operation==='publishRun'?'publish':operation==='startRun'?'execute':'control'):'publish'):'read';
   const allowed=await authorize(action,verified,db,metadata(row));
   if(!allowed){
    if(write)reject('AUTHORITY_REQUIRED','Current publication or execution authority is required.');
    reject('ACCESS_DENIED','Integration access denied.');
   }
   if(executor&&provider.descriptor.transport==='local-cli'&&!runLocal)
    reject('RUNNER_UNAVAILABLE','This executor needs an isolated managed Runner profile.');
   const linkOnly=provider.descriptor.dimension==='design'&&row.check_result?.data?.mode==='link-only'&&
    ['getReference','getSnapshot'].includes(operation);
   if(!configure&&row.status!=='verified'&&!linkOnly&&!['probe','validateResource'].includes(operation))
    reject('CONNECTION_UNVERIFIED','Verify the selected connection before using it.');
   const observe=executor&&observations.has(operation);
   if(executor&&(write||observe)&&(!allowed.job||!allowed.grant))
    reject('AUTHORITY_REQUIRED','A frozen execution job and grant are required.');
   const tracker=provider.descriptor.dimension==='tracking';
   const document=provider.descriptor.dimension==='docs';
   const binding=[verified.projectId,connectionId,verified.featureId];
   const owns=async nativeId=>Boolean(await one(db,`SELECT 1 FROM iam.integration_work
    WHERE project_id=$1 AND connection_id=$2 AND feature_id=$3 AND external_id=$4`,[...binding,nativeId]));
   // Tracking destinations can contain work for multiple Features. Exact local
   // reservations anchor all references. Documentation sources remain readable.
   if(tracker||document&&write&&!creates.has(operation)){
    for(const nativeId of [input.externalId,input.parentId,input.dependencyId].filter(Boolean))
     if(!await owns(nativeId))reject('WORK_SCOPE','The record is not registered to this Feature.');
   }
   let operationKey;
   if(write||observe){
    const key=text(observe?allowed.operation?.requestKey:requestKey,200);if(!key)reject('REQUEST_KEY','A stable operation key is required.');
    operationKey=key;
    const fingerprint=executor?hash(['startRun',row.resources,executionIdentity(allowed,row.provider_id)]):hash([operation,input,row.resources]);
    locked=(await one(db,'SELECT pg_try_advisory_lock(hashtextextended($1,50)) AS locked',[JSON.stringify([...binding,key])])).locked;
    if(!locked)return {state:'pending'};
    op=observe||operation==='publishRun'?await one(db,`SELECT * FROM iam.integration_operations WHERE project_id=$1 AND connection_id=$2
     AND feature_id=$3 AND request_key=$4`,[...binding,key]):await one(db,`INSERT INTO iam.integration_operations(project_id,connection_id,feature_id,request_key,fingerprint) VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(project_id,connection_id,feature_id,request_key) DO UPDATE SET request_key=excluded.request_key RETURNING *`,[...binding,key,fingerprint]);
    if(!op)reject('OPERATION_REQUIRED','No reserved execution attempt was found.');
    if(op.fingerprint!==fingerprint)reject('REQUEST_CONFLICT','This operation key already refers to another request.');
    if(write){
     if(op.state==='succeeded'&&operation!=='publishRun')return {state:'succeeded',receipt:op.receipt};
     await db.query("UPDATE iam.integration_operations SET state='uncertain' WHERE id=$1",[op.id]);
    }
   }
   const credential=row.sealed?secrets.open(row.sealed,'integration:'+verified.projectId+':'+connectionId+':'+row.provider_id):{};
   const values=Object.values(credential).filter(value=>typeof value==='string'&&value.length);
   function sanitize(value){
    if(typeof value==='string')return values.reduce((result,secret)=>result.split(secret).join('[redacted]'),value);
    if(Array.isArray(value))return value.map(sanitize);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value)
     .filter(([key])=>!['authorization','token','password','credential','secret'].includes(key.toLowerCase()))
     .map(([key,item])=>[key,sanitize(item)]));
    return value;
   }
   const connection=metadata(row);
   const deadline=AbortSignal.timeout(timeoutMs);
   const currentSignal=signal?AbortSignal.any([signal,deadline]):deadline;
   const network=row.base_url?transport(connection,credential,currentSignal,fetcher):{};
   let permit=allowed;
   async function checkAction(requested){
    const fresh=await scope(db,verified);
    const current=await load(db,fresh,connectionId);
    if(row.provider_id===openProject&&operation!=='probe'&&await mappedDestination(db,fresh.projectId,fresh.featureId)!==String(row.resources.project))
     reject('BINDING_CHANGED','The feature destination changed during the operation.');
    if(current.revision!==row.revision)reject('BINDING_CHANGED','The connection changed during the operation.');
    if(operation==='publishRun'&&requested==='execute')requested='publish';
    if(requested!=='read'&&requested!==action)reject('AUTHORITY_REQUIRED','The requested authority exceeds the operation scope.');
    permit=await authorize(requested==='read'&&(configure||executor&&write)?action:requested,fresh,db,connection);
    if(!permit)reject('AUTHORITY_REQUIRED','Current operation authority is required.');
    if(executor&&operationKey&&hash(executionIdentity(permit,row.provider_id))!==hash(executionIdentity(allowed,row.provider_id)))
     reject('EXECUTION_SCOPE','The frozen execution authority changed.');
    if(requested==='read'&&row.provider_id==='design.penpot'&&row.resources.bundleHash&&resolveDesign){
     try{permit={...permit,designStorageProjectId:fresh.featureId,
      designReference:await resolveDesign(fresh,row.resources.bundleHash,{configure})};}
     catch{reject('REFERENCE_MISSING','The approved design export is unavailable for this scope.');}
    }
    return permit;
   }
   async function persist(value){
    if(!op)reject('OPERATION_REQUIRED','An operation reservation is required.');
    const safe=publicReceipt(sanitize(value));
    await db.query("UPDATE iam.integration_operations SET receipt=coalesce(receipt,'{}')||$2::jsonb WHERE id=$1",[op.id,safe]);
    return safe;
   }
   const scopedRequest=async args=>{
    if(!network.request)reject('TRANSPORT_UNAVAILABLE','This connection has no HTTP transport.');
    // GraphQL and Outline use POST for reads. Within this trusted-adapter API,
    // operation dispatch is the boundary for distinguishing reads and writes.
    await checkAction(write?action:'read');
    return network.request(args);
   };
   const context={
    scope:{...allowed?.scope,...verified},connection,configurationCheck:configure,
    operation:op?{id:op.id,requestKey:op.request_key,receipt:op.receipt}:undefined,
    signal:currentSignal,timeoutMs,authorize:checkAction,request:scopedRequest,download:network.download,
    publishBranch:async headSha=>{
     if(operation!=='publishRun'||!op||!runLocal||!op.receipt?.commitSha||op.receipt.commitSha!==headSha)
      reject('PUBLICATION_SCOPE','Observe a verified executor commit first.');
     await checkAction('publish');
     if(permit.publication!==headSha||!permit.githubRepository)reject('PUBLICATION_SCOPE','Review this commit before publication.');
     return runLocal({scope:verified,operation:op.id,authority:permit,signal:currentSignal,connection,mode:'publish',
      command:{tool:row.provider_id.slice(9).replace('claude-code','claude'),args:[],cwd:'/work',headSha,repository:permit.githubRepository}});
    },
    github:async(name,payload)=>{
     const githubWrite=['createPullRequest','createIssue','updateIssue','addComment'].includes(name);
     if(githubWrite&&!write)reject('AUTHORITY_REQUIRED','GitHub write authority is required.');
     if(name==='createPullRequest'){
      const head=allowed?.job?.inputs?.job_branch||allowed?.branch;
      const base=allowed?.job?.repository?.base_branch||allowed?.baseBranch;
      if(!head||!base||head!==payload?.head||base!==payload?.base)
       reject('GITHUB_SCOPE','The pull request must use the frozen execution branch and base.');
     }
     await checkAction(githubWrite?action:'read');
     let bound=await githubBinding?.(verified,permit);
     if(!bound){
      const repositoryId=allowed?.job?.repository?.repository_id||allowed?.scope?.repositoryId||allowed?.repositoryId;
      const selectedRepository=row.provider_id==='executor.github-copilot'?row.resources.repository:null;
      if(repositoryId||selectedRepository){
       const {rows}=await db.query(`SELECT c.*,c.sealed IS NOT NULL AS has_credential,b.resources
        FROM iam.integration_bindings b JOIN iam.integration_connections c ON c.project_id=b.project_id AND c.id=b.connection_id
        JOIN pm_workspace.project_repositories r ON r.project=b.project_id AND r.repository_id=b.resources->>'repositoryId'
        WHERE b.project_id=$1 AND b.feature_id=$2 AND c.provider_id='tracking.github-issues'
        AND c.status='verified' AND ($3::text IS NULL OR r.repository_id=$3)
        AND ($4::text IS NULL OR lower(b.resources->>'repository')=lower($4))`,
        [verified.projectId,verified.featureId,repositoryId??null,selectedRepository]);
       if(rows.length===1){
        const githubRow=rows[0];
        const githubCredential=secrets.open(githubRow.sealed,'integration:'+verified.projectId+':'+githubRow.id+':'+githubRow.provider_id);
        for(const value of Object.values(githubCredential))if(typeof value==='string'&&value&&!values.includes(value))values.push(value);
        const githubTransport=transport(metadata(githubRow),githubCredential,currentSignal,fetcher);
        bound={repository:githubRow.resources.repository,
         request:(method,path,body,query)=>githubTransport.request({method,path,body,query})};
       }
      }
     }
     if(!bound)reject('GITHUB_BINDING_REQUIRED','A separate Project GitHub binding is required.');
     return github(bound.request,bound.repository,name,payload);
    },
    runLocal:async command=>{
     if(!executor)reject('RUNNER_SCOPE','A managed Runner operation is required.');
     await checkAction(write?action:'read');
     if(!runLocal)reject('RUNNER_UNAVAILABLE','The managed Runner is unavailable.');
     const worktree=permit?.worktree||permit?.scope?.worktree;
     if(!worktree||command?.cwd!==worktree||!['opencode','codex','claude','antigravity','git'].includes(command?.tool)||
        !Array.isArray(command.args)||command.args.length>100||command.args.some(arg=>typeof arg!=='string'||arg.length>16000||arg.includes('\0')))
      reject('RUNNER_SCOPE','The installed tool invocation is invalid.');
     const tool=row.provider_id.replace(/^executor\./,'').replace('claude-code','claude');
     const lookup=command.sessionId!==undefined;
     const inspect=inspection[command.tool].some(args=>JSON.stringify(args)===JSON.stringify(command.args))||
      command.tool==='git'&&JSON.stringify(command.args)===JSON.stringify(['merge-base',permit.job?.repository?.base_sha,'HEAD']);
     if(command.tool!==tool&&command.tool!=='git'||
      (lookup?(!op||command.tool!==tool||command.args.length||command.stdin!==undefined||
       ![op.id,op.receipt?.externalId].includes(command.sessionId)):
       inspect?command.stdin!==undefined:(!write||operation!=='startRun'||command.tool!==tool)))
      reject('RUNNER_SCOPE','The invocation does not match the authorized attempt.');
     return runLocal({command,authority:permit,scope:verified,operation:op?.id,signal:currentSignal,connection,
      launchAuthorized:!lookup&&write&&operation==='startRun',
      mode:lookup?'observe':inspect?'inspect':'launch'});
    },
    record:persist,
    reconcile:async lookup=>{
     if(!op||!['uncertain','pending'].includes(op.state))return undefined;
     const found=await lookup(op.receipt);
     if(!found)throw Object.assign(Error('No confirmed result was found. The original write remains uncertain.'),{
      safe:true,code:'RECONCILIATION_REQUIRED',retryable:true,uncertain:true});
     return found;
    }
   };
   const probe=configure?await provider.perform('probe',{resource:row.resources},context):null;
   const result=probe&&probe.state!=='succeeded'?probe:await provider.perform(operation,{...input,resource:row.resources},context);
   if(tracker&&operation==='listWork'&&result.state==='succeeded'){
    const selected=[];
    for(const item of result.data)if(await owns(item.externalId))selected.push(item);
    result.data=selected;
   }
   if(configure){
    if(row.provider_id===openProject&&result.state==='succeeded'){
     await checkAction('read');
     await db.query('UPDATE iam.integration_bindings SET resources=$4 WHERE project_id=$1 AND connection_id=$2 AND feature_id=$3',[...binding,row.resources]);
    }
    const status=result.state==='succeeded'?(result.data?.mode==='link-only'?'configured':'verified'):'error';
    await db.query('UPDATE iam.integration_connections SET status=$2,check_result=$3 WHERE id=$1 AND revision=$4',
     [connectionId,status,sanitize(result.state==='succeeded'?{state:result.state,data:result.data}:{state:result.state,error:result.error}),row.revision]);
   }
   if(op){
    await db.query('BEGIN');
    try{
     if(executor&&result.error?.code&&op&&!result.receipt?.failureCategory)await persist({failureCategory:result.error.code});
     const confirmed=result.receipt?await persist(result.receipt):null;
     if(result.state==='succeeded'&&creates.has(operation)&&confirmed?.externalId){
      const owner=await one(db,`INSERT INTO iam.integration_work(project_id,connection_id,feature_id,external_id) VALUES($1,$2,$3,$4)
       ON CONFLICT(project_id,connection_id,external_id) DO UPDATE SET external_id=excluded.external_id RETURNING feature_id`,[...binding,confirmed.externalId]);
      if(owner.feature_id!==verified.featureId)reject('WORK_SCOPE','The remote record belongs to another Feature.');
     }
     await db.query('UPDATE iam.integration_operations SET state=$2 WHERE id=$1',[op.id,result.state]);
     await db.query('COMMIT');
    }catch(error){await db.query('ROLLBACK');throw error;}
   }
   return sanitize(result);
  }catch(error){
   if(error.safe)return fail(error.code,error.message,Boolean(error.retryable),error.uncertain?'uncertain':'failed');
   return fail('INTEGRATION_UNAVAILABLE','The integration operation is unavailable.',true,op&&write?'uncertain':'failed');
  }finally{
   try{if(locked)await db.query('SELECT pg_advisory_unlock_all()');}
   finally{db.release();}
  }
 }
 const research=require('../../research-ledger.cjs').ledger(pool,scope);
 function projectResearch(projectId){
  const hint={projectId,[parentOnly]:true};
  return {
   research:(_,authorize,...args)=>research(hint,authorize,...args),
   async list(_,authorize){
    if(!await authorize('read',await scope(pool,hint)))throw Error('Access denied');
    const result=await projectConnections(pool,projectId);
    return {connections:result.connections.filter(c=>c.providerId.startsWith('research.'))};
   },
   perform(_,id,operation,input,options){
    if(!['investigate','progress','cancel'].includes(operation))throw Error('Invalid research action');
    return perform(hint,id,operation,input,options);
   }
  };
 }
 const sessions=independentSessions?require('../independent.cjs').independent(independentSessions):{};
 async function resolveService({parentId,featureId,projectId},providerId){
  // Resolve ownership before looking at credentials. An unavailable owner must
  // never cause an ambiguous native destination to resolve to another tenant.
  const owner=parentId?'p.id=$1':featureId?
   "EXISTS (SELECT 1 FROM pm_workspace.features f WHERE f.parent_project_id=p.id AND f.workspace_id=p.workspace_id AND f.id=$1 AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb)":
   "(p.tracker_project_id=$1 OR EXISTS (SELECT 1 FROM pm_workspace.features f WHERE f.parent_project_id=p.id AND f.workspace_id=p.workspace_id AND f.binding_mode='override' AND f.tracker_override_id=$1 AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb))";
  if(![openProject,'docs.outline'].includes(providerId)||(!parentId&&!featureId&&!(Number(projectId)>0)))throw Error('Project scope required');
  // An existing feature binding takes precedence over other connections the
  // parent manages. A disabled bound connection must not fall through.
  const binding=featureId&&!parentId?`AND (NOT EXISTS (
    SELECT 1 FROM iam.integration_bindings b JOIN iam.integration_connections bound
      ON bound.id=b.connection_id AND bound.project_id=b.project_id
    WHERE b.feature_id=$1 AND b.project_id=p.id AND bound.provider_id=$2
   ) OR EXISTS (
    SELECT 1 FROM iam.integration_bindings b
    WHERE b.feature_id=$1 AND b.project_id=p.id AND b.connection_id=c.id
   ))`:'';
  const {rows}=await pool.query(`SELECT c.id,c.project_id,c.provider_id,c.base_url,c.sealed,c.config
   FROM pm_workspace.projects p LEFT JOIN iam.integration_connections c ON c.project_id=p.id
    AND c.provider_id=$2 AND c.config ? 'projectResources' AND c.status IN ('configured','verified')
   WHERE p.archived_at IS NULL AND ${owner} ${binding} LIMIT 2`,[parentId||featureId||projectId,providerId]);
  if(rows.length!==1||!rows[0].sealed)throw Error('A unique active project '+providerId+' connection is required');
  const row=rows[0],credential=secrets.open(row.sealed,'integration:'+row.project_id+':'+row.id+':'+row.provider_id);
  if(!credential?.token)throw Error('Project service credential missing');
  return {connection:metadata(row),credential};
 }
 async function withProjectService(scope,providerId,run){
  const {connection,credential}=await resolveService(scope,providerId);
  return run({connectionId:connection.connectionId,endpoint:connection.baseUrl,token:credential.token});
 }
 async function openProjectRequest({parentId,featureId,projectId},method,path,body,signal){
  if(!path.startsWith('/api/v3/')||path.includes('#'))throw Error('Invalid OpenProject API path');
  const {connection,credential}=await resolveService({parentId,featureId,projectId},openProject);
  const index=path.indexOf('?'),query=index<0?{}:Object.fromEntries(new URLSearchParams(path.slice(index+1)));
  const timeout=AbortSignal.timeout(timeoutMs);
  return transport(connection,credential,signal?AbortSignal.any([signal,timeout]):timeout,fetcher)
   .request({method,path:index<0?path:path.slice(0,index),query,body});
 }
 return {withProjectService,openProjectRequest,providers,list,change,perform,currentExecution,projectConnections,configureProject,research,projectResearch,...sessions};
}
module.exports={createManager,UUID};

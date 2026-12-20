'use strict';
const {catalog,definition,hash,signature,fingerprint,assertSupported}=require('./catalog.cjs');
const {assemble,inferValidated}=require('./assemble.cjs');
const {suiteFixtures,schemaFor,semanticCheck}=require('./fixtures.cjs');
const {createRepository}=require('./repository.cjs');
const {inherited}=require('./system.cjs');
const {registry:installed,releaseId}=require('./contracts.cjs');
const {createLifecycle}=require('./lifecycle.cjs');
const approval=require('./approval.cjs');
const denied=message=>{throw Object.assign(Error(message),{status:403,code:'PROMPT_ACCESS_DENIED'});};
function createService({pool,authorize,modelFor,infer,projectPreview,attestationEvidence,now=()=>Date.now(),registry=installed}){
 const definition=registry.latest,repo=createRepository(pool,{definition,registry}),lifecycle=createLifecycle(pool,{now,registry});
 async function access(project,actor,action){if(!await authorize(project,actor,action))denied('Project prompt '+action+' permission required.');}
 async function retained(project,key,id,targetScope='project'){if(id===0){const e=definition(key);return {revision:0,instructions:e.defaultInstructions,author:'built-in',compatibility:signature(e)};}const r=targetScope==='system'?(await pool.query('SELECT * FROM pm_prompts.system_revisions WHERE key=$1 AND revision=$2',[key,id])).rows[0]:await repo.revision(pool,project,key,id);if(!r?.instructions)throw Object.assign(Error('Revision text has been purged or does not exist. Rollback is unavailable.'),{status:410});return r;}
 async function candidateAccess(project,key,id,targetScope){
  if(targetScope==='system'){const h=(await pool.query('SELECT draft,active FROM pm_prompts.system_heads WHERE key=$1',[key])).rows[0],local=await repo.head(pool,project,key);if(id!==(h?.draft??h?.active??0)&&id!==local.system_revision)denied('Testers can access only the current system candidate or this project’s pinned revision.');return;}
  const h=await repo.head(pool,project,key),parent=await inherited(pool,h,key,definition(key));
  if(id!==(h.draft??h.active??parent.revision))denied('Testers can access only the current project candidate.');
 }
 async function list(project,actor,role,targetScope='project'){
  await access(project,actor,'read');const admin=await authorize(project,actor,'edit'),tester=await repo.isTester(project,actor);
  const selfApproved=admin?await approval.status(pool,project,actor):{eligible:false,enabled:false,allowed:false};
  const items=[];
  for(const listed of Object.values(catalog).filter(e=>!role||e.role===role)){
   const entry=definition(listed.key);
   const h=await repo.head(pool,project,entry.key);const active=targetScope!=='system'&&h.active?await retained(project,entry.key,h.active):null;
   const parent=await inherited(pool,targetScope==='system'?{}:h,entry.key,entry);
   const sysHead=targetScope==='system'?(await pool.query('SELECT * FROM pm_prompts.system_heads WHERE key=$1',[entry.key])).rows[0]:null;
   const candidate=targetScope==='system'&&sysHead?.draft?await retained(project,entry.key,sysHead.draft,'system'):h.draft&&targetScope!=='system'?await retained(project,entry.key,h.draft):null;
   const candidateScope=targetScope==='system'?'system':candidate?'project':active?'project':parent.origin;
   const candidateRevision=candidate?.revision??active?.revision??parent.revision;
   let original;try{original=(active||parent).release_id?registry.get(entry.key,(active||parent).release_id):registry.compatible(entry.key,(active||parent).compatibility);}catch{original=null;}
   const lifecycleStatus=original?await lifecycle.status(pool,entry.key,original):null;
   const latestTest=admin||tester?(await pool.query('SELECT id,revision,tester,fingerprint,status,summary,finished_at,expires_at,target_scope,wall_ms FROM pm_prompts.tests WHERE project_id=$1 AND key=$2 AND revision=$3 AND target_scope=$4 ORDER BY started_at DESC LIMIT 1',[project,entry.key,candidateRevision,candidateRevision===0?'built-in':candidateScope])).rows[0]:undefined;
   let qualified=false,modelAvailable=false,candidateFingerprint;
   try{const model=await modelFor(project,entry.key),fp=fingerprint(entry,(active||parent).instructions,model);candidateFingerprint=fingerprint(entry,(candidate||active||parent).instructions,model);modelAvailable=true;qualified=active?h.active_fingerprint===fp:!!(await pool.query('SELECT 1 FROM pm_prompts.baselines WHERE fingerprint=$1 AND key=$2',[fp,entry.key])).rowCount;}catch{/* Unavailable model is reported; editing remains usable. */}
   items.push({...entry,rules:entry.rules,version:h.version,activeRevision:h.active,draftRevision:h.draft,
    origin:active?'project':parent.origin,inheritedRevision:parent.revision,pinnedRevision:h.system_revision,
    compatibility:(active||parent).compatibility!==signature(entry)||!qualified?'Needs revalidation':'Current',modelAvailable,
    releaseId:releaseId(entry),originalContract:original?{contractVersion:original.contractVersion,builderVersion:original.builderVersion,rulesVersion:original.rulesVersion}:null,
    withdrawal:lifecycleStatus?.withdrawal||entry.withdrawal,
    contractComparison:admin||tester?{original:original?{rules:original.rules,defaultInstructions:original.defaultInstructions,bindings:original.bindings}:null,latest:{rules:entry.rules,defaultInstructions:entry.defaultInstructions,bindings:entry.bindings}}:undefined,
    instructions:admin||tester?(candidate?.instructions||active?.instructions||parent.instructions):undefined,
    candidateScope,candidateRevision,latestTest,systemVersion:sysHead?.version||0,
    canEdit:admin&&targetScope!=='system',selfApproval:selfApproved,canTest:selfApproved.allowed||tester&&candidate?.author!==actor,canActivate:admin&&targetScope!=='system'&&latestTest?.status==='passed'&&latestTest.fingerprint===candidateFingerprint&&(latestTest.summary?.approvalMode==='administrator-self'?selfApproved.allowed&&latestTest.tester===actor:latestTest.tester!==actor)&&Date.parse(latestTest.expires_at)>now(),author:admin||tester?candidate?.author:undefined});
  }
  return {prompts:items,role,migrated:items.length>0};
 }
 async function save(project,key,text,actor,expected){await access(project,actor,'edit');return repo.save(project,key,text,actor,expected);}
 async function test(project,key,id,actor,targetScope='project',workPackageId){
  await access(project,actor,'read');const selfApproved=await authorize(project,actor,'edit')&&await approval.allowed(pool,project,actor);
  if(!selfApproved&&!await repo.isTester(project,actor))denied('A designated Prompt Tester must run this suite, or an authorized administrator must enable self-approval.');
  await candidateAccess(project,key,id,targetScope);
  const r=await retained(project,key,id,targetScope);if(r.author===actor&&!selfApproved)denied('The revision author cannot attest their own instructions unless Administrator self-approval is available and enabled.');
  const entry=definition(key);await lifecycle.assertExecutable(pool,key,entry);if(r.compatibility!==signature(entry))throw Object.assign(Error('Save a new revision against the current contract before testing.'),{status:409});
  const model=await modelFor(project,key),fp=fingerprint(entry,r.instructions,model);
  const preview=await projectPreview(project,actor,key,workPackageId);await access(project,actor,'read');
  const evidence=hash(preview),approvalMode=selfApproved?'administrator-self':'independent',scope=hash({project,actor,targetScope,approvalMode});
  const cached=await repo.cachedTest(project,key,id,actor,fp,evidence,scope);if(cached)return {passed:true,cached:true,testId:cached.id,fingerprint:fp,...cached.summary};
  const reservation=await repo.beginTest(project,key,r,actor,fp,evidence,scope,600000,id===0?'built-in':targetScope,workPackageId),started=now();let completed=0;
  const lease=await require('../renewable-lease.cjs').acquire({key:'prompt.testLease',renew:()=>repo.renewTest(project,key,actor,reservation.id)});
  const checkAccess=async()=>{await access(project,actor,'read');await lifecycle.assertExecutable(pool,key,entry);if(selfApproved?!(await authorize(project,actor,'edit')&&await approval.allowed(pool,project,actor)):!await repo.isTester(project,actor))denied('Administrative access or the approval policy changed; run the suite under the current policy.');if(hash(await projectPreview(project,actor,key,workPackageId))!==evidence)throw Error('Project preview evidence changed; run the suite again.');lease.check();};
  try{
   return await lease.run(async()=>{
   for(const fixture of suiteFixtures(key,r.instructions,model,entry))for(let repeat=0;repeat<2;repeat++){
    const result=await inferValidated({key,instructions:r.instructions,context:fixture.context,schema:schemaFor(key,fixture.context),model,entry,
     infer:request=>infer(project,key,request),checkAccess});semanticCheck(key,fixture,result.output);completed++;
   }
   await inferValidated({key,instructions:r.instructions,context:preview,schema:schemaFor(key,preview),model,entry,infer:request=>infer(project,key,request),checkAccess});completed++;
   await checkAccess();if(fingerprint(entry,r.instructions,await modelFor(project,key))!==fp)throw Error('Model configuration changed during testing.');
   const summary={approvalMode,cases:completed,suiteVersion:entry.suiteVersion,contractVersion:entry.contractVersion,projectPreview:true,reservationMs:reservation.reservation,effectiveDailyWallMs:reservation.budget};
   await lease.stop();lease.check();
   await repo.finishTest(project,key,actor,reservation.id,true,now()-started,summary);return {passed:true,testId:reservation.id,fingerprint:fp,...summary};
   });
  }catch(error){await repo.finishTest(project,key,actor,reservation.id,false,now()-started,{cases:completed,code:error.code||'PROMPT_TEST_FAILED'});throw error;}
  finally{await lease.stop();}
 }
 async function activate(project,key,id,actor,expected){await access(project,actor,'edit');const r=await retained(project,key,id),entry=definition(key);await lifecycle.assertExecutable(pool,key,entry);
  const fp=fingerprint(entry,r.instructions,await modelFor(project,key));
  const t=(await pool.query("SELECT * FROM pm_prompts.tests WHERE project_id=$1 AND key=$2 AND revision=$3 AND fingerprint=$4 AND target_scope='project' AND status='passed' ORDER BY finished_at DESC LIMIT 1",[project,key,id,fp])).rows[0];
  if(!t)throw Object.assign(Error('A passing suite under the current approval policy is required before activation.'),{status:409,code:'PROMPT_ATTESTATION_REQUIRED'});
  const evidence=attestationEvidence?await attestationEvidence(project,t):await projectPreview(project,actor,key,t.preview_work_package_id);
  const result=await repo.activate(project,key,id,actor,expected,fp,hash(evidence),t.id);
  await pool.query("UPDATE pm_prompts.revalidation_requests SET state='activated' WHERE project_id=$1 AND key=$2 AND revision=$3 AND target_release=$4",[project,key,id,releaseId(entry)]);return result;
 }
 async function reset(project,key,actor,expected){await access(project,actor,'edit');definition(key);return repo.reset(project,key,actor,expected);}
 async function history(project,key,actor){await access(project,actor,'edit');definition(key);return repo.history(project,key);}
 async function assignTester(project,tester,actor,remove=false){await access(project,actor,'edit');if(typeof tester!=='string'||!tester.trim()||tester.length>100)throw Object.assign(Error('Enter a valid tester identity.'),{status:400});if(remove){await pool.query('DELETE FROM pm_prompts.testers WHERE project_id=$1 AND actor=$2',[project,tester]);await repo.audit(pool,project,'*',actor,'tester_removed',{tester});}else await repo.assignTester(project,tester,actor);return {assigned:!remove};}
 async function setSelfApproval(project,actor,enabled){
  await access(project,actor,'edit');if(typeof enabled!=='boolean')throw Object.assign(Error('Choose whether Administrator self-approval is enabled.'),{status:400});
  return repo.transaction(async db=>{
   await approval.lock(db,{write:true});await repo.lock(db,project,'self-approval');
   if(enabled&&!(await approval.status(db,project,actor)).eligible)denied('Current project administration permission is required for self-approval.');
   await db.query('INSERT INTO pm_prompts.self_approval(project_id,enabled,approved_by) VALUES($1,$2,$3) ON CONFLICT(project_id) DO UPDATE SET enabled=$2,approved_by=$3,updated_at=now()',[project,enabled,actor]);
   await repo.audit(db,project,'*',actor,'self_approval_changed',{enabled});
   return {enabled,message:enabled?'Administrator self-approval enabled. Authorized administrators can run the required tests and activate their own passing revisions. Adding users does not change this policy.':'Independent approval is required.'};
  });
 }
 async function preview(project,key,id,actor,targetScope='project',workPackageId){await access(project,actor,'read');if(!await authorize(project,actor,'edit')){if(!await repo.isTester(project,actor))denied('Prompt editor or tester permission required.');await candidateAccess(project,key,id,targetScope);}const r=await retained(project,key,id,targetScope);const context=await projectPreview(project,actor,key,workPackageId);return assemble({key,instructions:r.instructions,context,schema:schemaFor(key,context),model:await modelFor(project,key)});}
 async function inherit(project,key,selected,actor,expected){await access(project,actor,'edit');if(selected!==null&&(!Number.isSafeInteger(selected)||selected<1))throw Object.assign(Error('Choose a retained system revision or follow latest.'),{status:400});if(selected!==null)await retained(project,key,selected,'system');return repo.transaction(async db=>{await repo.lock(db,project,key);const h=await repo.head(db,project,key);if(h.version!==expected)require('./repository.cjs').conflict();await db.query('INSERT INTO pm_prompts.heads(project_id,key,version,system_revision) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,key) DO UPDATE SET version=$3,system_revision=$4',[project,key,h.version+1,selected]);await repo.audit(db,project,key,actor,'inheritance_changed',{oldRevision:h.system_revision,revision:selected});return {version:h.version+1};});}
 async function move(project,key,actor,expected){
  await access(project,actor,'edit');const h=await repo.head(pool,project,key),entry=definition(key);if(h.version!==expected)require('./repository.cjs').conflict();
  const parent=await inherited(pool,{system_revision:null},key,entry);if(parent.compatibility!==signature(entry))throw Object.assign(Error('A compatible system default must be qualified and activated first.'),{status:409});
  const model=await modelFor(project,key),fp=fingerprint(entry,parent.instructions,model);
  if(!(await pool.query('SELECT 1 FROM pm_prompts.baselines WHERE key=$1 AND fingerprint=$2',[key,fp])).rowCount)throw Object.assign(Error('Qualify the current system baseline for this project model before migration.'),{status:409,code:'PROMPT_BASELINE_REQUIRED'});
  const staged=(await pool.query('SELECT 1 FROM pm_prompts.contract_changes WHERE key=$1 AND release_id=$2 AND staged_at IS NOT NULL',[key,releaseId(entry)])).rowCount;
  if(staged)await lifecycle.request(project,key,releaseId(entry),actor);
  let result;
  if(h.active){const r=await retained(project,key,h.active);result=await repo.save(project,key,r.instructions,actor,expected);}
  else result=await inherit(project,key,null,actor,expected);
  await repo.audit(pool,project,key,actor,'revalidation_requested',{revision:result.revision??parent.revision});
  if(staged)await pool.query("UPDATE pm_prompts.revalidation_requests SET state='prepared',revision=$4 WHERE project_id=$1 AND key=$2 AND target_release=$3",[project,key,releaseId(entry),result.revision??null]);
  return {...result,message:'Moved to the current contract without activating changes. Run revalidation under the current approval policy.'};
 }
 return {list,save,test,activate,reset,history,assignTester,setSelfApproval,preview,inherit,move,repo};
}
module.exports={createService};

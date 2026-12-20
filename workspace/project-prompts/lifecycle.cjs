'use strict';
const {hash,signature,fingerprint,validateChange,assertSupported}=require('./catalog.cjs');
const {descriptor,releaseId,registry:installed}=require('./contracts.cjs');
const {createRepository,conflict}=require('./repository.cjs');
const approval=require('./approval.cjs');
const reject=(message,code='PROMPT_LIFECYCLE_CONFLICT',status=409)=>{throw Object.assign(Error(message),{status,code});};
function createLifecycle(pool,{registry=installed,now=()=>Date.now(),modelForProject}={}){
 const repo=createRepository(pool);
 const audit=(db,key,actor,action,detail)=>db.query('INSERT INTO pm_prompts.system_audit(key,actor,action,detail) VALUES($1,$2,$3,$4)',[key,actor,action,detail]);
 async function changes(db,key){return (await db.query('SELECT * FROM pm_prompts.contract_changes WHERE key=$1 ORDER BY created_at,release_id',[key])).rows;}
 async function propose(key,input,actor){
  const next=registry.latest(key),previous=registry.get(key,input.fromRelease),id=releaseId(next);
  if(id===input.fromRelease)reject('The installed target must differ from its predecessor.');
  if(!['patch','compatibility-affecting'].includes(input.classification)||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>2000)reject('Declare the change classification and a reason.',undefined,400);
  // Classification is revalidated on independent review; no reviewer identity is
  // accepted from this request or inferred from the proposing administrator.
  if(input.classification==='patch'&&signature(previous)!==signature(next)||input.classification==='compatibility-affecting'&&next.compatibilityVersion<=previous.compatibilityVersion)reject('The declared classification does not match the compatibility versions.');
  return repo.transaction(async db=>{
   await repo.lock(db,'system',key+':contract');
   if((await db.query('SELECT 1 FROM pm_prompts.contract_changes WHERE key=$1 AND release_id=$2',[key,id])).rowCount)conflict();
   await db.query('INSERT INTO pm_prompts.contract_changes(key,release_id,from_release,from_descriptor,to_descriptor,classification,reason,author) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[key,id,input.fromRelease,descriptor(previous),descriptor(next),input.classification,input.reason.trim(),actor]);
   await audit(db,key,actor,'contract_change_proposed',{releaseId:id,fromRelease:input.fromRelease,classification:input.classification});return {releaseId:id,state:'awaiting-review'};
  });
 }
 async function review(key,id,actor){return repo.transaction(async db=>{
  await repo.lock(db,'system',key+':contract');const c=(await db.query('SELECT * FROM pm_prompts.contract_changes WHERE key=$1 AND release_id=$2 FOR UPDATE',[key,id])).rows[0];
  await approval.lock(db);const selfApproved=await approval.systemAllowed(db,actor);
  if(!c||c.reviewer&&!(c.review_mode==='administrator-self'&&!c.staged_at&&c.author!==actor)||c.author===actor&&!selfApproved)reject('A different administrator must review the declaration unless Administrator self-approval is enabled for an authorized administrator.');
  const previous=registry.get(key,c.from_release),next=registry.get(key,id);
  if(hash(c.from_descriptor)!==hash(descriptor(previous))||hash(c.to_descriptor)!==hash(descriptor(next)))reject('The installed contract differs from the declared change.');
  validateChange(previous,next,{classification:c.classification,author:c.author,reviewer:actor,administratorSelfReview:selfApproved});
  await db.query('UPDATE pm_prompts.contract_changes SET reviewer=$3,reviewed_at=now(),review_mode=$4 WHERE key=$1 AND release_id=$2',[key,id,actor,c.author===actor?'administrator-self':'independent']);
  await audit(db,key,actor,'contract_change_reviewed',{releaseId:id,classification:c.classification,approvalMode:c.author===actor?'administrator-self':'independent'});return {releaseId:id,state:'reviewed'};
 });}
 async function stage(key,id,actor,{graceDays=7,models=[]}={}){
  if(modelForProject){
   const projects=(await pool.query('SELECT id FROM pm_workspace.features')).rows;
   models=[...new Map((await Promise.all(projects.map(p=>modelForProject(p.id,key)))).map(m=>[hash(m),m])).values()];
  }
  if(!Number.isSafeInteger(graceDays)||graceDays<1||graceDays>90||!Array.isArray(models)||!models.length||models.length>100)reject('Supply the affected model configurations and a grace window from 1 to 90 days.',undefined,400);
  return repo.transaction(async db=>{
   await repo.lock(db,'system',key+':contract');const c=(await db.query('SELECT * FROM pm_prompts.contract_changes WHERE key=$1 AND release_id=$2 FOR UPDATE',[key,id])).rows[0];
   if(!c?.reviewer||c.staged_at)reject('Review this declaration before staging it once.');
   await approval.lock(db);if(c.review_mode==='administrator-self'&&!await approval.systemAllowed(db,c.reviewer))reject('Administrative access or the self-approval policy changed. Obtain an independent review before staging.');
   const target=registry.get(key,id);assertSupported(target);
   if(releaseId(registry.latest(key))!==id)reject('Stage the currently installed target.');
   // Qualify the unmodified system baseline for every actual affected model
   // before any project is asked to migrate. No fixture evidence is inserted here.
   const selected=(await db.query('SELECT r.instructions,r.compatibility FROM pm_prompts.system_heads h JOIN pm_prompts.system_revisions r ON r.key=h.key AND r.revision=h.active WHERE h.key=$1',[key])).rows[0];
   if(selected&&selected.compatibility!==signature(target))reject('Activate a compatible system default before staging project migration.','PROMPT_BASELINE_REQUIRED');
   const text=selected?.compatibility===signature(target)?selected.instructions:target.defaultInstructions;
   for(const model of models){const fp=fingerprint(target,text,model);if(!(await db.query('SELECT 1 FROM pm_prompts.baselines WHERE key=$1 AND fingerprint=$2',[key,fp])).rowCount)reject('Qualify the target system baseline for every affected model before staging.','PROMPT_BASELINE_REQUIRED');}
   const deadline=new Date(now()+graceDays*86400000).toISOString();
   await db.query('UPDATE pm_prompts.contract_changes SET staged_at=now(),grace_days=$3,grace_deadline=$4,models=$5 WHERE key=$1 AND release_id=$2',[key,id,graceDays,deadline,JSON.stringify(models)]);
   await audit(db,key,actor,'contract_change_staged',{releaseId:id,graceDays,deadline,modelHashes:models.map(hash)});
   return {releaseId:id,state:'staged',deadline};
  });
 }
 async function withdraw(key,id,actor,{reason,replacement,deadline,emergency=false}={}){
  if(typeof reason!=='string'||!reason.trim()||reason.length>2000||typeof replacement!=='string')reject('A withdrawal reason and installed replacement are required.',undefined,400);
  const old=registry.get(key,id),next=registry.get(key,replacement);assertSupported(next);
  const instant=now(),at=emergency?instant:Date.parse(deadline);
  if(id===replacement||!Number.isFinite(at)||at<instant)reject('Choose a different replacement and an exact future deadline.',undefined,400);
  return repo.transaction(async db=>{
   await repo.lock(db,'system',key+':contract');
   await assertExecutable(db,key,next);
   // A replacement must already be staged and baseline-qualified. Emergency
   // withdrawal can block immediately, but cannot manufacture a qualification.
   const staged=(await db.query('SELECT 1 FROM pm_prompts.contract_changes WHERE key=$1 AND release_id=$2 AND staged_at IS NOT NULL',[key,replacement])).rowCount;
   if(!staged)reject('Stage and qualify the replacement before withdrawing this contract.','PROMPT_BASELINE_REQUIRED');
   const existing=(await db.query('SELECT * FROM pm_prompts.withdrawals WHERE key=$1 AND release_id=$2 FOR UPDATE',[key,id])).rows[0];
   if(existing&&Date.parse(existing.deadline)<=at)reject('A withdrawal deadline can only be brought forward.');
   await db.query('INSERT INTO pm_prompts.withdrawals(key,release_id,reason,replacement,deadline,actor) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(key,release_id) DO UPDATE SET reason=$3,replacement=$4,deadline=$5,actor=$6',[key,releaseId(old),reason.trim(),replacement,new Date(at).toISOString(),actor]);
   await audit(db,key,actor,'contract_withdrawn',{releaseId:id,replacement,deadline:new Date(at).toISOString(),emergency});
   return {releaseId:id,replacement,deadline:new Date(at).toISOString(),reason:reason.trim()};
  });
 }
 async function status(db,key,entry){
  const id=releaseId(entry),all=await changes(db,key);
  const withdrawal=(await db.query('SELECT reason,replacement,deadline FROM pm_prompts.withdrawals WHERE key=$1 AND release_id=$2',[key,id])).rows[0];
  const upgrade=all.filter(c=>c.from_release===id&&c.staged_at&&c.classification==='compatibility-affecting').sort((a,b)=>Date.parse(a.grace_deadline)-Date.parse(b.grace_deadline))[0];
  const notices=[withdrawal,upgrade&&{reason:upgrade.reason,replacement:upgrade.release_id,deadline:upgrade.grace_deadline}].filter(Boolean);
  const notice=notices.sort((a,b)=>Date.parse(a.deadline)-Date.parse(b.deadline))[0];
  return {releaseId:id,withdrawal:notice||null,blocked:!!notice&&now()>=Date.parse(notice.deadline),upgrade:upgrade?{releaseId:upgrade.release_id,classification:upgrade.classification,deadline:upgrade.grace_deadline}:null};
 }
 async function assertExecutable(db,key,entry){
  assertSupported(entry,now());const state=await status(db,key,entry);
  if(state.blocked)reject('Prompt contract withdrawn: '+state.withdrawal.reason+'. Restart with current configuration.','PROMPT_CONTRACT_WITHDRAWN');
  return state;
 }
 async function productionEntry(db,key){
  const target=registry.latest(key),id=releaseId(target),change=(await changes(db,key)).find(c=>c.release_id===id);
  if(change?.staged_at)return target;
  if(change)return registry.get(key,change.from_release);
  // A newly installed release does not become the production default simply by
  // being present on disk. Initial deployment has only one descriptor per key.
  const versions=registry.all(key),position=versions.findIndex(e=>releaseId(e)===id);
  return versions.slice(0,position).at(-1)||target;
 }
 async function assertActivatable(db,key,entry){
  await assertExecutable(db,key,entry);
  const production=await productionEntry(db,key);
  if(releaseId(production)!==releaseId(entry))reject('Stage the independently reviewed, baseline-qualified contract before activating project overrides.','PROMPT_BASELINE_REQUIRED');
 }
 async function request(project,key,target,actor,{automatic=false}={}){return repo.transaction(async db=>{
  await repo.lock(db,project,'revalidation');
  const e=registry.get(key,target),c=(await db.query('SELECT * FROM pm_prompts.contract_changes WHERE key=$1 AND release_id=$2 AND staged_at IS NOT NULL',[key,target])).rows[0];
  if(!c||signature(e)!==signature(registry.latest(key)))reject('Stage a compatible target baseline before requesting project revalidation.','PROMPT_BASELINE_REQUIRED');
  const existing=(await db.query('SELECT * FROM pm_prompts.revalidation_requests WHERE project_id=$1 AND key=$2 AND target_release=$3',[project,key,target])).rows[0];
  if(existing)return {requested:true,cached:true,state:existing.state};
  const policy=(await db.query('SELECT starts_per_hour,revalidations_per_hour,daily_wall_ms,suite_reservation_ms FROM pm_prompts.policy WHERE project_id=$1',[project])).rows[0]||{starts_per_hour:5,revalidations_per_hour:1,daily_wall_ms:14400000,suite_reservation_ms:600000};
  const count=Number((await db.query("SELECT count(*) AS count FROM pm_prompts.revalidation_requests WHERE project_id=$1 AND created_at>now()-interval '1 hour'",[project])).rows[0].count);
  if(count>=Math.min(policy.starts_per_hour,policy.revalidations_per_hour))reject('Project revalidation request rate reached. Retry after the hourly window.','PROMPT_REVALIDATION_RATE_LIMIT',429);
  await db.query('INSERT INTO pm_prompts.revalidation_requests(project_id,key,target_release,requested_by,automatic) VALUES($1,$2,$3,$4,$5)',[project,key,target,actor,automatic]);
  await repo.audit(db,project,key,actor,'revalidation_requested',{releaseId:target,automatic});
  return {requested:true,state:'pending',message:'A tester must attest a prepared candidate under the current approval policy. No model test has been started.'};
 });}
 async function list(key){return {installed:registry.all(key).map(e=>({releaseId:releaseId(e),...descriptor(e)})),changes:await changes(pool,key),withdrawals:(await pool.query('SELECT * FROM pm_prompts.withdrawals WHERE key=$1 ORDER BY deadline',[key])).rows};}
 async function schedule(){
  const staged=(await pool.query("SELECT * FROM pm_prompts.contract_changes WHERE staged_at IS NOT NULL AND classification='compatibility-affecting' ORDER BY staged_at")).rows;
  let requested=0,deferred=0;
  for(const c of staged){
   const prior=signature(registry.get(c.key,c.from_release));
   const projects=(await pool.query('SELECT DISTINCT h.project_id FROM pm_prompts.heads h LEFT JOIN pm_prompts.revisions r ON r.project_id=h.project_id AND r.key=h.key AND r.revision=h.active LEFT JOIN pm_prompts.system_heads sh ON sh.key=h.key LEFT JOIN pm_prompts.system_revisions sr ON sr.key=h.key AND sr.revision=COALESCE(h.system_revision,sh.active) WHERE h.key=$1 AND (r.compatibility=$2 OR h.active IS NULL AND sr.compatibility=$2)',[c.key,prior])).rows;
   for(const p of projects)try{const r=await request(p.project_id,c.key,c.release_id,'contract-rollout-worker',{automatic:true});if(!r.cached)requested++;}catch(error){if(error.status===429)deferred++;else throw error;}
  }
  return {requested,deferred};
 }
 return {propose,review,stage,withdraw,status,assertExecutable,assertActivatable,productionEntry,request,list,schedule};
}
module.exports={createLifecycle};

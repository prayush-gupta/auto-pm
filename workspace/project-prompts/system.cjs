'use strict';
const {definition,signature,checkInstructions,assertSupported}=require('./catalog.cjs');
const approval=require('./approval.cjs');
const {createRepository,conflict}=require('./repository.cjs');
async function inherited(db,head,key,entry=definition(key)){
 const selected=head.system_revision??(await db.query('SELECT active FROM pm_prompts.system_heads WHERE key=$1',[key])).rows[0]?.active;
 if(!selected)return {instructions:entry.defaultInstructions,revision:0,origin:'built-in',compatibility:signature(entry)};
 const r=(await db.query('SELECT * FROM pm_prompts.system_revisions WHERE key=$1 AND revision=$2',[key,selected])).rows[0];
 if(!r?.instructions)throw Object.assign(Error('Pinned system revision is unavailable. Move to the latest compatible revision and retest.'),{status:409,code:'PROMPT_PIN_UNAVAILABLE'});
 return {...r,origin:'system'};
}
function createSystemRepository(pool,{verifyTest}={}){
 const repo=createRepository(pool);
 async function save(key,text,actor,expected){const e=definition(key);checkInstructions(text,e);return repo.transaction(async db=>{
  await repo.lock(db,'system',key);const h=(await db.query('SELECT * FROM pm_prompts.system_heads WHERE key=$1',[key])).rows[0]||{version:0};if(h.version!==expected)conflict();
  const n=h.version+1;await db.query('INSERT INTO pm_prompts.system_revisions(key,revision,instructions,author,compatibility,release_id) VALUES($1,$2,$3,$4,$5,$6)',[key,n,text,actor,signature(e),require('./contracts.cjs').releaseId(e)]);
  await db.query('INSERT INTO pm_prompts.system_heads(key,version,draft) VALUES($1,$2,$2) ON CONFLICT(key) DO UPDATE SET version=$2,draft=$2',[key,n]);
  await db.query('INSERT INTO pm_prompts.system_audit(key,actor,action,detail) VALUES($1,$2,$3,$4)',[key,actor,'draft_saved',{revision:n}]);return {version:n,revision:n};
 });}
 async function activate(key,id,actor,expected){return repo.transaction(async db=>{
  await repo.lock(db,'system',key);const h=(await db.query('SELECT * FROM pm_prompts.system_heads WHERE key=$1',[key])).rows[0];if(!h||h.version!==expected)conflict();
  await repo.lock(db,'system',key+':contract');
  await require('./lifecycle.cjs').createLifecycle(pool).assertExecutable(db,key,definition(key));
  const r=(await db.query('SELECT * FROM pm_prompts.system_revisions WHERE key=$1 AND revision=$2',[key,id])).rows[0];
  if(!r?.instructions||r.compatibility!==signature(definition(key)))throw Object.assign(Error('System revision requires contract revalidation.'),{status:409});
  assertSupported(definition(key));
  await approval.lock(db);const selfApproved=await approval.systemAllowed(db,actor);
  const tests=(await db.query("SELECT t.* FROM pm_prompts.tests t LEFT JOIN pm_prompts.testers a ON a.project_id=t.project_id AND a.actor=t.tester WHERE t.key=$1 AND t.revision=$2 AND t.target_scope='system' AND t.status='passed' AND t.expires_at>now() AND ((a.actor IS NOT NULL AND t.tester<>$3 AND t.tester<>$4 AND t.summary->>'approvalMode' IS DISTINCT FROM 'administrator-self') OR ($5 AND t.tester=$3 AND t.summary->>'approvalMode'='administrator-self' AND EXISTS(SELECT 1 FROM pm_prompts.self_approval s WHERE s.project_id=t.project_id AND s.enabled AND pm_prompts.can_self_approve(s.project_id,$3))))",[key,id,actor,r.author,selfApproved])).rows;
  if(!tests.length)throw Object.assign(Error('A passing suite under the current approval policy must qualify this system revision for at least one model.'),{status:409});
  if(!verifyTest)throw Object.assign(Error('System activation requires current evidence verification.'),{status:409});
  for(const t of tests)if(!await verifyTest(t))throw Object.assign(Error('System test evidence or model changed; retest before activation.'),{status:409});
  for(const t of tests)await db.query('INSERT INTO pm_prompts.baselines(fingerprint,key,test_id,qualified_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[t.fingerprint,key,t.id,actor]);
  await db.query('UPDATE pm_prompts.system_heads SET active=$2,version=version+1 WHERE key=$1',[key,id]);
  await db.query('INSERT INTO pm_prompts.system_audit(key,actor,action,detail) VALUES($1,$2,$3,$4)',[key,actor,'activated',{oldRevision:h.active,revision:id,approvalMode:tests.some(t=>t.summary?.approvalMode==='administrator-self')?'administrator-self':'independent'}]);
  // Project-scoped audit stores hashes/revision IDs only, never instruction text.
  for(const t of tests)await repo.audit(db,t.project_id,key,actor,'system_activated',{oldRevision:h.active,revision:id,testId:t.id,fingerprint:t.fingerprint,approvalMode:t.summary?.approvalMode||'independent'});
  return {version:h.version+1,active:id};
 });}
 return {save,activate,list:async()=>({heads:(await pool.query('SELECT * FROM pm_prompts.system_heads')).rows}),
  history:async key=>(await pool.query('SELECT * FROM pm_prompts.system_revisions WHERE key=$1 ORDER BY revision DESC',[key])).rows};
}
module.exports={inherited,createSystemRepository};

'use strict';
const {randomUUID}=require('node:crypto');
const {definition:defaultDefinition,checkInstructions,signature}=require('./catalog.cjs');
const approval=require('./approval.cjs');
const conflict=()=>{throw Object.assign(Error('Prompt changed. Your text was preserved; reload and compare the latest revision.'),{status:409,code:'PROMPT_CONFLICT'});};
function createRepository(pool,{definition=defaultDefinition,registry}={}){
 async function transaction(run){const db=await pool.connect();try{await db.query('BEGIN');const r=await run(db);await db.query('COMMIT');return r}catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}}
 async function lock(db,project,key){await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['project-prompt:'+project+':'+key]);}
 async function head(db,project,key){return (await db.query('SELECT * FROM pm_prompts.heads WHERE project_id=$1 AND key=$2',[project,key])).rows[0]||{version:0,draft:null,active:null,system_revision:null};}
 async function revision(db,project,key,id){return (await db.query('SELECT * FROM pm_prompts.revisions WHERE project_id=$1 AND key=$2 AND revision=$3',[project,key,id])).rows[0];}
 async function audit(db,project,key,actor,action,detail){await db.query('INSERT INTO pm_prompts.audit(project_id,key,actor,action,detail) VALUES($1,$2,$3,$4,$5)',[project,key,actor,action,detail]);}
 async function save(project,key,text,actor,expected){const entry=definition(key);checkInstructions(text,entry);return transaction(async db=>{
  await lock(db,project,key);const h=await head(db,project,key);if(h.version!==expected)conflict();
  const n=h.version+1;await db.query('INSERT INTO pm_prompts.revisions(project_id,key,revision,instructions,author,compatibility,release_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[project,key,n,text,actor,signature(entry),require('./contracts.cjs').releaseId(entry)]);
  await db.query('INSERT INTO pm_prompts.heads(project_id,key,version,draft) VALUES($1,$2,$3,$3) ON CONFLICT(project_id,key) DO UPDATE SET version=$3,draft=$3',[project,key,n]);
  await audit(db,project,key,actor,'draft_saved',{revision:n});return {version:n,revision:n};
 });}
 async function activate(project,key,id,actor,expected,fingerprint,evidenceHash,testId){return transaction(async db=>{
  await lock(db,project,key);const h=await head(db,project,key);if(h.version!==expected)conflict();const r=await revision(db,project,key,id);
  await lock(db,'system',key+':contract');
  await require('./lifecycle.cjs').createLifecycle(pool,{registry}).assertActivatable(db,key,definition(key));
  if(!r?.instructions||r.compatibility!==signature(definition(key)))throw Object.assign(Error('Revision unavailable or needs contract revalidation.'),{status:409});
  await approval.lock(db);const selfApproved=await approval.allowed(db,project,actor);
  const test=(await db.query("SELECT t.* FROM pm_prompts.tests t LEFT JOIN pm_prompts.testers a ON a.project_id=t.project_id AND a.actor=t.tester WHERE t.project_id=$1 AND t.key=$2 AND t.revision=$3 AND t.fingerprint=$4 AND t.target_scope='project' AND t.status='passed' AND t.expires_at>now() AND ((a.actor IS NOT NULL AND t.tester<>$5 AND t.tester<>$6 AND t.summary->>'approvalMode' IS DISTINCT FROM 'administrator-self') OR ($8 AND t.tester=$5 AND t.summary->>'approvalMode'='administrator-self')) AND t.evidence_hash=$7 ORDER BY t.finished_at DESC LIMIT 1",[project,key,id,fingerprint,actor,r.author,evidenceHash,selfApproved])).rows[0];
  if(!test)throw Object.assign(Error('A passing suite and project preview under the current approval policy are required before activation.'),{status:409,code:'PROMPT_ATTESTATION_REQUIRED'});
  if(testId&&test.id!==testId)throw Object.assign(Error('Attestation changed during activation. Reload and retry.'),{status:409,code:'PROMPT_ATTESTATION_REQUIRED'});
  if(test.summary?.approvalMode!=='administrator-self'&&!(await db.query('SELECT pm_prompts.tester_current_access($1,$2) AS allowed',[project,test.tester])).rows[0]?.allowed)throw Object.assign(Error('The attesting tester no longer has project access.'),{status:403,code:'PROMPT_ACCESS_DENIED'});
  await db.query('UPDATE pm_prompts.heads SET active=$3,active_fingerprint=$4,active_test=$5,version=version+1 WHERE project_id=$1 AND key=$2',[project,key,id,fingerprint,test.id]);
  await audit(db,project,key,actor,'activated',{oldRevision:h.active,revision:id,testId:test.id,fingerprint,approvalMode:test.summary?.approvalMode||'independent'});return {version:h.version+1,active:id};
 });}
 async function reset(project,key,actor,expected){return transaction(async db=>{await lock(db,project,key);const h=await head(db,project,key);if(h.version!==expected)conflict();await db.query('UPDATE pm_prompts.heads SET active=NULL,active_fingerprint=NULL,active_test=NULL,version=version+1 WHERE project_id=$1 AND key=$2',[project,key]);await audit(db,project,key,actor,'reset',{oldRevision:h.active});return {version:h.version+1};});}
 async function beginTest(project,key,r,actor,fp,evidenceHash,scopeHash,estimate,targetScope='project',workPackageId=null){return transaction(async db=>{
  await lock(db,project,'suite');const p=(await db.query('SELECT * FROM pm_prompts.policy WHERE project_id=$1',[project])).rows[0]||{starts_per_hour:5,daily_wall_ms:14400000};
  await db.query("UPDATE pm_prompts.tests SET status='failed',wall_ms=GREATEST(reserved_ms,extract(epoch FROM clock_timestamp()-started_at)*1000),finished_at=now(),summary='{\"code\":\"TEST_LEASE_EXPIRED\"}' WHERE project_id=$1 AND status='running' AND (expires_at IS NULL OR expires_at<=clock_timestamp())",[project]);
  const stats=(await db.query("SELECT count(*) FILTER(WHERE started_at>now()-interval '1 hour')::int AS starts,COALESCE(sum(CASE WHEN status='running' THEN reserved_ms ELSE wall_ms END) FILTER(WHERE started_at>=date_trunc('day',now())),0)::bigint AS used,count(*) FILTER(WHERE status='running')::int AS running FROM pm_prompts.tests WHERE project_id=$1",[project])).rows[0];
  const measured=(await db.query("SELECT COALESCE(max(wall_ms),0)::bigint AS cost FROM pm_prompts.tests WHERE project_id=$1 AND status='passed'",[project])).rows[0];
  const reservation=Math.max(Number(p.suite_reservation_ms??600000),estimate,Number(measured.cost));const budget=Math.max(Number(p.daily_wall_ms),reservation*2);
  if(stats.running||stats.starts>=p.starts_per_hour||Number(stats.used)+reservation>budget)throw Object.assign(Error('Project prompt-test concurrency, hourly limit or daily wall-clock budget reached.'),{status:429});
  const id=randomUUID();await db.query(`INSERT INTO pm_prompts.tests(id,project_id,key,revision,tester,fingerprint,evidence_hash,scope_hash,status,reserved_ms,target_scope,preview_work_package_id,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'running',$9,$10,$11,${require('../timeout-policy.cjs').sqlExpiry('prompt.testLease')})`,[id,project,key,r.revision,actor,fp,evidenceHash,scopeHash,reservation,targetScope,workPackageId]);
  await audit(db,project,key,actor,'test_started',{testId:id,revision:r.revision,fingerprint:fp});return {id,budget,reservation};
 });}
 async function finishTest(project,key,actor,id,passed,wall,summary){return transaction(async db=>{
  const settled=await db.query(`UPDATE pm_prompts.tests SET status=$3,wall_ms=$4,summary=$5,finished_at=now(),expires_at=${require("./../timeout-policy.cjs").sqlExpiry("workspace.project-prompts.repository.lease.1","now()")} WHERE project_id=$1 AND id=$2 AND key=$7 AND tester=$6 AND status='running' AND (NOT $8 OR expires_at>clock_timestamp())`,[project,id,passed?'passed':'failed',wall,summary,actor,key,passed]);
  if(!settled.rowCount)throw Object.assign(Error('Prompt-test lease expired or changed. No passing evidence was recorded.'),{status:409,code:'PROMPT_TEST_LEASE_EXPIRED'});
  await audit(db,project,key,actor,passed?'test_passed':'test_failed',{testId:id,wallMs:wall,...summary});
 });}
 async function renewTest(project,key,actor,id){
  return (await pool.query(`UPDATE pm_prompts.tests SET expires_at=${require('../timeout-policy.cjs').sqlExpiry('prompt.testLease')} WHERE project_id=$1 AND key=$2 AND tester=$3 AND id=$4 AND status='running' AND expires_at>clock_timestamp() RETURNING id`,[project,key,actor,id])).rowCount===1;
 }
 return {transaction,lock,head,revision,audit,save,activate,reset,beginTest,finishTest,renewTest,
  history:async(project,key)=>(await pool.query('SELECT revision,author,created_at,compatibility,purged_at,instructions FROM pm_prompts.revisions WHERE project_id=$1 AND key=$2 ORDER BY revision DESC',[project,key])).rows,
  isTester:async(project,actor)=>!!(await pool.query('SELECT 1 FROM pm_prompts.testers WHERE project_id=$1 AND actor=$2',[project,actor])).rowCount,
  assignTester:async(project,actor,by)=>{await pool.query('INSERT INTO pm_prompts.testers(project_id,actor,assigned_by) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[project,actor,by]);await audit(pool,project,'*',by,'tester_assigned',{tester:actor});},
  cachedTest:async(project,key,id,actor,fp,evidence,scope)=>(await pool.query("SELECT id,summary FROM pm_prompts.tests WHERE project_id=$1 AND key=$2 AND revision=$3 AND tester=$4 AND fingerprint=$5 AND evidence_hash=$6 AND scope_hash=$7 AND status='passed' AND expires_at>now() ORDER BY finished_at DESC LIMIT 1",[project,key,id,actor,fp,evidence,scope])).rows[0],pool};
}
module.exports={createRepository,conflict};

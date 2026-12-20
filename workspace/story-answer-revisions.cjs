'use strict';
const {randomUUID}=require('node:crypto');
const {hash,transaction}=require('./planning-modes.cjs');
const contract=require('./story-answer-revision.cjs');
const sourceManifest=input=>input.sources.map(s=>({id:s.id,hash:s.hash,url:s.url,revision:s.revision,authoritative:s.authoritative!==false}));
const answerManifest=input=>input.answers.map(a=>({id:a.id,version:a.version,question_id:a.question_id,hash:hash(a.content),receipt:hash(a.publication)}));
function evidenceHash(input){return hash({requirements:input.requirementsFingerprint,answers:answerManifest(input),sources:sourceManifest(input),architecture:input.architecture,unresolved:input.unresolved,dismissed:input.dismissed,issues:input.issues});}
function materialHash(input){return hash({requirements:input.requirementsFingerprint,answers:answerManifest(input),sources:sourceManifest(input),architecture:input.architecture,issues:input.issues});}
function dependenciesMatch(input,result){const resolved=new Set([...input.answers.flatMap(a=>[a.question,...(a.aliases||[])]),...(input.dismissed||[]).map(q=>q.question)].map(contract.questionKey));const expected=new Set([...input.base.questions.filter(q=>!resolved.has(contract.questionKey(q))),...(input.unresolved||[]).map(q=>q.question)].map(contract.questionKey));const saved=new Set(result.output.ambiguities.map(contract.questionKey));return expected.size===saved.size&&[...expected].every(q=>saved.has(q));}
function matches(input,result){const b=input.base,o=result.output;return hash({criteria:b.criteria.map(c=>c.text),user_story:b.user_story,business_rationale:b.business_rationale,dependencies:b.dependencies,technical_considerations:b.technical_considerations,risks:b.risks,questions:b.questions})===hash({criteria:o.acceptance_criteria,user_story:o.user_story,business_rationale:o.business_rationale,dependencies:o.dependencies,technical_considerations:o.technical_considerations,risks:o.risks,questions:o.ambiguities});}
function createService({pool,load,infer,operation,finish,audit,tracker}){
 async function head(db,project,story){return (await db.query('SELECT r.* FROM pm_planning.story_answer_heads h JOIN pm_planning.story_answer_revisions r ON r.id=h.revision_id WHERE h.project_id=$1 AND h.story_id=$2',[project,story])).rows[0];}
 async function prepare(project,story){
  const db=await pool.connect();let activeOperation;
  try{
   await db.query('SELECT pg_advisory_lock(hashtextextended($1,0))',['answer-revision:'+project+':'+story]);
   const input=await load(project,story);if(!input.answers.length)throw Error('No complete published answers are available for this story.');
   const current=await head(db,project,story),evidence=evidenceHash(input),baseHash=hash(input.base.raw);
   if(current&&current.evidence_hash===evidence&&(current.base_hash===baseHash||matches(input,current.result)))return current;
   if(current&&materialHash(current.input)===materialHash(input)&&matches(input,current.result)&&dependenciesMatch(input,current.result))return current;
   if(current&&hash(current.answers)===hash(answerManifest(input))&&materialHash(current.input)!==materialHash(input))throw Error('Evidence changed after this answer revision. Review the saved revision before applying the same answers again.');
   if(current&&current.base_hash!==baseHash&&!matches(input,current.result))throw Error('The story changed since the last saved answer revision. Review the baseline before applying more answers.');
   const priorIds=new Set((current?.answers||[]).map(a=>a.id+':'+a.version));
   const pendingAll=input.answers.filter(a=>!priorIds.has(a.id+':'+a.version)),pending=pendingAll.filter(a=>!a.context_issue);
   const verifiedContext=pendingAll.filter(a=>a.context_issue).map(a=>({answer_id:a.id,outcome:'context_verified',criterion_ids:[],source_ids:[a.source_id],explanation:'All linked sources were retrieved successfully; the earlier source traversal warning no longer applies.',gap:''}));
   const generationInput={...input,base:current&&current.base_hash===baseHash?contract.baseline({description:{raw:current.result.description}}):input.base,answers:pending,allAnswers:input.answers,priorApplications:[...(current?.result.applications||[]).filter(a=>input.answers.some(answer=>answer.id===a.answer_id)),...verifiedContext]};
   const key=hash({contract:'answer-application-v1',base:baseHash,evidence,parent:current?.id||null}),prior=(await db.query('SELECT * FROM pm_planning.story_answer_revisions WHERE project_id=$1 AND story_id=$2 AND input_hash=$3',[project,story,key])).rows[0];if(prior)return prior;
   let result,patch,error;
   if(!pending.length){result=contract.apply(generationInput,{patches:[],applications:[]});if(current&&matches({base:contract.baseline({description:{raw:result.description}})},current.result))return current;}
   const op=await operation(db,project,'answer_revision',story+':'+key,{story,key});
   activeOperation=op;await db.query("UPDATE pm_planning.operations SET result_ref=coalesce(result_ref,'{}'::jsonb)||jsonb_build_object('story_id',$2::bigint) WHERE id=$1 AND status<>'succeeded'",[op.id,story]);
   for(let attempt=1;!result&&attempt<=3;attempt++){
    patch=await infer(op,'apply-answers-v1:'+attempt,contract.promptFor(generationInput,error),contract.schemaFor(generationInput),attempt);
    try{result=contract.apply(generationInput,patch);break;}catch(e){error=e.message;}
   }
   if(!result){await db.query("UPDATE pm_planning.operations SET status='needs_retry',failure_reason=$2 WHERE id=$1",[op.id,error]);throw Error('Answer application failed; the last saved revision is unchanged: '+error);}
   await db.query('SELECT pg_advisory_lock(hashtextextended($1,0))',['blockers:'+project]);
   try{
    const fresh=await load(project,story);if(hash(fresh.base.raw)!==baseHash||evidenceHash(fresh)!==evidence)throw Error('Story, answers or evidence changed during answer application; the last saved revision is unchanged.');
    return await transaction(db,async()=>{
    const revision=await db.query(`INSERT INTO pm_planning.story_answer_revisions(id,project_id,story_id,revision,parent_id,input_hash,base_hash,requirements_fingerprint,evidence_hash,answers,sources,input,result,operation_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,[randomUUID(),project,story,(current?.revision||0)+1,current?.id||null,key,baseHash,input.requirementsFingerprint,evidence,JSON.stringify(answerManifest(input)),JSON.stringify(sourceManifest(input)),input,result,op.id]);
    const saved=revision.rows[0];
    await db.query('INSERT INTO pm_planning.story_answer_heads(project_id,story_id,revision_id) VALUES($1,$2,$3) ON CONFLICT(project_id,story_id) DO UPDATE SET revision_id=EXCLUDED.revision_id',[project,story,saved.id]);
    await finish(db,op.id,{story_id:story,revision_id:saved.id,revision:saved.revision,ready:result.output.ready_for_development});await audit(db,project,'system','answer revision saved',saved.id,{story_id:story,revision:saved.revision,answers:saved.answers,gaps:result.gaps});return saved;
    });
   }finally{await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',['blockers:'+project]);}
  }catch(error){if(activeOperation)await db.query("UPDATE pm_planning.operations SET status='needs_retry',failure_reason=$2 WHERE id=$1 AND status<>'succeeded'",[activeOperation.id,error.message]);throw error;}
  finally{await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',['answer-revision:'+project+':'+story]);db.release();}
 }
 async function reusable(project,story){
  const row=await head(pool,project,story);if(!row)return null;
  const receipt=(await pool.query('SELECT receipt FROM pm_planning.story_answer_publications WHERE revision_id=$1',[row.id])).rows[0];if(!receipt)return null;
  const input=await load(project,story);if(materialHash(input)!==materialHash(row.input)||!matches(input,row.result)||!dependenciesMatch(input,row.result))throw Error('Published answer revision is stale; review the changed story or evidence.');
  const output={...row.result.output,recommended_priority:input.fields.current.priority,story_points:input.fields.current.story_points,category:input.fields.current.category||''};
  const raw=row.result.description,start=raw.indexOf('<!-- auto-pm:grooming:start -->'),end=raw.indexOf('<!-- auto-pm:grooming:end -->');
  const identity=(await pool.query('SELECT requested_model,provider FROM pm_planning.llm_calls WHERE operation_id=$1 ORDER BY queued_at DESC LIMIT 1',[row.operation_id])).rows[0];
  return {done:true,model:identity?.requested_model||'saved-answer-revision',provider:identity?.provider||'saved-revision',message:{role:'assistant',content:JSON.stringify(output)},answer_revision:{id:row.id,revision:row.revision,reused:true,grooming_block:raw.slice(start,end+'<!-- auto-pm:grooming:end -->'.length)}};
 }
 async function publish(db,row,story){
  const input=await load(row.project_id,row.story_id);
  if(evidenceHash(input)!==row.evidence_hash)throw Error('Answer revision evidence changed before publication.');
  const prior=(await db.query('SELECT receipt FROM pm_planning.story_answer_publications WHERE revision_id=$1',[row.id])).rows[0];
  const expected=row.result.description;
  if(prior&&matches(input,row.result))return prior.receipt;
  if(story.description?.raw!==expected){
   if(hash(input.base.raw)!==row.base_hash)throw Error('The saved story changed before revision publication.');
   try{await tracker('PATCH','/api/v3/work_packages/'+story.id,{lockVersion:story.lockVersion,description:{raw:expected}});}catch(error){const actual=await tracker('GET','/api/v3/work_packages/'+story.id);if(actual.description?.raw!==expected)throw error;}
  }
  const actual=await tracker('GET','/api/v3/work_packages/'+story.id);if(actual.description?.raw!==expected||actual._links.status.href!==story._links.status.href)throw Error('Answer revision read-back failed.');
  const receipt={story_id:story.id,revision_id:row.id,lock_version:actual.lockVersion,description_hash:hash(expected)};
  await db.query('INSERT INTO pm_planning.story_answer_publications(revision_id,receipt) VALUES($1,$2) ON CONFLICT DO NOTHING',[row.id,receipt]);await audit(db,row.project_id,'system','answer revision published',row.id,receipt);return receipt;
 }
 return {prepare,reusable,publish,head,evidenceHash};
}
module.exports={createService,evidenceHash,answerManifest,sourceManifest};

const {randomUUID}=require('node:crypto');
const {hash,transaction,lockProjectMode}=require('./planning-modes.cjs');
const {approvedSources,previewApprovedDocuments}=require('./reconciliation.cjs');
const {enqueue}=require('./planning-outbox.cjs');

async function transact(pool,fn){
  const db=await pool.connect();
  try{return await transaction(db,()=>fn(db));}finally{db.release();}
}
const validKey=key=>typeof key==='string'&&/^[\w:-]{1,100}$/.test(key);
async function runRecon(pool,projectId,{key,actor,additionalSources=[]},analyze=previewApprovedDocuments){
  if(!validKey(key)||!actor)throw Error('Recon requires an actor and request key');
  const name=projectId+':recon:'+key;
  const {rows:[project]}=await pool.query('SELECT id,version,content FROM pm_workspace.features WHERE id=$1',[projectId]);
  if(!project)throw Error('Unknown project');
  const manifest=[...approvedSources(project),...additionalSources].map(({id,sourceType,type,url,text,updatedAt})=>({id,type:sourceType??type,url,updatedAt,hash:hash(text)}));
  const lookup=db=>db.query('SELECT request_hash,result_ref FROM pm_planning.operations WHERE idempotency_key=$1',[name]).then(r=>r.rows[0]);
  const config={extractorVersion:'approved-docs-v1',threshold:0.85,pairCap:30};
  const digest=hash({manifest,config,actor});
  function replay(previous){
    if(previous.request_hash!==digest)throw Error('Recon request identity conflicts with the current source');
    return previous.result_ref;
  }
  const prior=await lookup(pool);
  if(prior)return replay(prior);
  const {rows:ignored}=await pool.query('SELECT gap_hash FROM pm_planning.recon_ignored WHERE project_id=$1',[projectId]);
  const cache={
    get:async key=>(await pool.query('SELECT facts FROM pm_planning.recon_fact_cache WHERE project_id=$1 AND cache_key=$2',[projectId,key])).rows[0]?.facts,
    set:(key,facts)=>pool.query(`INSERT INTO pm_planning.recon_fact_cache VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
      [projectId,key,facts]),
  };
  const findings=await analyze(project,{...config,cache,additionalSources,ignored:new Set(ignored.map(row=>row.gap_hash))});
  return transact(pool,async db=>{
    await lockProjectMode(db,projectId);
    const existing=await lookup(db);
    if(existing)return replay(existing);
    const {rows:[fresh]}=await db.query('SELECT version FROM pm_workspace.features WHERE id=$1',[projectId]);
    if(fresh.version!==project.version)throw Error('Approved source changed during reconciliation');
    const id=randomUUID(), result={id,findings:findings.map(finding=>({...finding,id:randomUUID()}))};
    await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
      VALUES ($1,$2,'recon',$3,$4,'succeeded',1,$5,now())`,[id,projectId,name,digest,result]);
    await db.query('INSERT INTO pm_planning.recon_runs(id,project_id,source_manifest,config) VALUES ($1,$2,$3,$4)',
      [id,projectId,JSON.stringify(manifest),config]);
    for(const finding of result.findings)await db.query('INSERT INTO pm_planning.recon_findings VALUES ($1,$2,$3,$4)',
      [finding.id,id,finding.gapHash,finding]);
    return result;
  });
}

async function decideRecon(pool,projectId,{key,actor,findingId,decision,rationale},connection){
  if(!validKey(key)||!actor||!['fix','ignore','doc_is_wrong'].includes(decision)||
    typeof rationale!=='string'||!rationale.trim()||rationale.length>2000)throw Error('A valid reconciliation decision and rationale are required');
  return (connection?fn=>fn(connection):fn=>transact(pool,fn))(async db=>{
    await lockProjectMode(db,projectId);
    const {rows:[finding]}=await db.query(`SELECT f.gap_hash,f.evidence FROM pm_planning.recon_findings f
      JOIN pm_planning.recon_runs r ON r.id=f.run_id WHERE f.id=$1 AND r.project_id=$2`,[findingId,projectId]);
    if(!finding)throw Error('Unknown reconciliation finding');
    const digest=hash({actor,decision,findingId,rationale}),identity=projectId+':recon-decision:'+key;
    const {rows:[prior]}=await db.query('SELECT request_hash,result_ref FROM pm_planning.operations WHERE idempotency_key=$1',[identity]);
    if(prior){
      if(prior.request_hash!==digest)throw Error('Reconciliation decision identity changed');
      return prior.result_ref;
    }
    const id=randomUUID(),result={id,findingId,decision,state:decision==='ignore'?'recorded':'pending_approval'};
    await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
      VALUES ($1,$2,'recon_decision',$3,$4,'succeeded',1,$5,now())`,[id,projectId,identity,digest,result]);
    await db.query(`INSERT INTO pm_planning.recon_decisions(id,finding_id,decision,actor_id,rationale) VALUES ($1,$2,$3,$4,$5)`,
      [id,findingId,decision,actor,rationale]);
    if(decision==='ignore')await db.query('INSERT INTO pm_planning.recon_ignored VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [projectId,finding.gap_hash,id]);
    else await enqueue(db,{operationId:id,projectId,topic:'recon_followup',key:'recon-followup:'+id,
      body:{projectId,findingId,decisionId:id,decision,state:'pending_approval'}});
    await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after,reason)
      VALUES ($1,$2,'user',$3,'recon_decision','finding',$4,$5,$6)`,[projectId,id,actor,findingId,result,rationale]);
    return result;
  });
}
module.exports={runRecon,decideRecon};
// Shared ingestion for deterministic architecture/repository findings. Uses the
// same operations, finding identities, ignore decisions and per-gap follow-ups.
async function recordStructuredFindings(db,projectId,key,actor,sources,findings){
 const identity=projectId+':recon:'+key,digest=hash({sources,findings});
 const previous=(await db.query('SELECT request_hash,result_ref FROM pm_planning.operations WHERE idempotency_key=$1',[identity])).rows[0];
 if(previous){if(previous.request_hash!==digest)throw Error('Structured reconciliation identity conflict');return previous.result_ref;}
 const ignored=new Set((await db.query('SELECT gap_hash FROM pm_planning.recon_ignored WHERE project_id=$1',[projectId])).rows.map(r=>r.gap_hash));
 const id=randomUUID(),result={id,findings:findings.filter(f=>!ignored.has(f.gapHash)).map(f=>({...f,id:randomUUID()}))};
 await db.query("INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at) VALUES($1,$2,'recon',$3,$4,'succeeded',1,$5,now())",[id,projectId,identity,digest,result]);
 await db.query('INSERT INTO pm_planning.recon_runs(id,project_id,source_manifest,config) VALUES($1,$2,$3,$4)',[id,projectId,JSON.stringify(sources),{extractorVersion:'bootstrap-structured-v1',actor}]);
 for(const f of result.findings)await db.query('INSERT INTO pm_planning.recon_findings VALUES($1,$2,$3,$4)',[f.id,id,f.gapHash,f]);
 return result;
}
module.exports.recordStructuredFindings=recordStructuredFindings;

async function listReconFollowups(pool,projectId){
  const {rows}=await pool.query(`SELECT d.id,d.finding_id,d.decision,d.rationale,f.evidence,e.status,o.result_ref
    FROM pm_planning.recon_decisions d JOIN pm_planning.recon_findings f ON f.id=d.finding_id
    JOIN pm_planning.recon_runs r ON r.id=f.run_id JOIN pm_planning.event_outbox e ON e.operation_id=d.id AND e.topic='recon_followup'
    LEFT JOIN pm_planning.operations o ON o.idempotency_key=r.project_id::text||':recon-followup:'||d.id::text
    WHERE r.project_id=$1 ORDER BY d.decided_at DESC`,[projectId]);
  return rows;
}

async function approveReconFollowup(pool,projectId,{decisionId,actor,approve,notes,change}){
  if(!actor||typeof approve!=='boolean'||typeof notes!=='string'||!notes.trim()||notes.length>2000)
    throw Error('A reviewer and explicit follow-up decision are required');
  return transact(pool,async db=>{
    const mode=await lockProjectMode(db,projectId);
    const {rows:[row]}=await db.query(`SELECT d.decision,d.rationale,e.id,e.body,f.evidence FROM pm_planning.recon_decisions d
      JOIN pm_planning.event_outbox e ON e.operation_id=d.id AND e.topic='recon_followup'
      JOIN pm_planning.recon_findings f ON f.id=d.finding_id WHERE d.id=$1 AND e.project_id=$2 FOR UPDATE OF e`,[decisionId,projectId]);
    if(!row)throw Error('Unknown reconciliation follow-up');
    const identity=projectId+':recon-followup:'+decisionId,digest=hash({actor,approve,notes,change});
    const {rows:[previous]}=await db.query('SELECT request_hash,result_ref FROM pm_planning.operations WHERE idempotency_key=$1',[identity]);
    if(previous){
      if(previous.request_hash!==digest)throw Error('Follow-up approval has already been decided');
      return previous.result_ref;
    }
    const id=randomUUID();
    const result={id,decisionId,notes:notes.trim(),state:approve?'approved_for_review_flow':'rejected',
      next:approve?(row.decision==='fix'?'story_change_proposal':'documentation_revision_review'):null};
    const corrective=row.decision==='fix'&&row.evidence.origin!=='architecture'&&
      (row.evidence.origin==='audit-review'||change?.kind==='corrective_story');
    if(approve&&corrective){
      require('./planning-modes.cjs').assertMode(mode,'incremental',mode.epoch);
      const title=typeof change?.title==='string'?change.title.trim():'';
      if(!change?.epicId||!title||title.length>180)throw Error('Choose an active Epic and a story title');
      const {rows:[epic]}=await db.query(`UPDATE pm_planning.epics SET next_story_no=next_story_no+1
        WHERE project_id=$1 AND id=$2 AND state='active'
        RETURNING tracker_wp_id,tracker_project_id,next_story_no-1 AS number`,[projectId,change.epicId]);
      if(!epic)throw Error('Choose an active Epic in this Feature');
      if((mode.tracker_project_id||process.env.AUTO_PM_PLANNING_MULTI_PROJECT==='1')&&
        String(mode.tracker_project_id)!==String(epic.tracker_project_id))throw Error('Epic is outside the bound OpenProject destination');
      const key=epic.tracker_wp_id+'-S'+String(epic.number).padStart(3,'0');
      const context=[row.evidence.reason,...(row.evidence.expected||[])].filter(Boolean).join('\n');
      const statement=[row.rationale,notes.trim(),context].filter(Boolean).join('\n\n').slice(0,4000);
      const snapshot={title,statement,
        decisionId,findingId:row.body.findingId,review:row.evidence.review};
      result.story={id:randomUUID(),key,epicId:change.epicId,title};
      await db.query(`INSERT INTO pm_planning.stories(id,project_id,epic_id,number,story_key,state,origin,adopted_snapshot)
        VALUES ($1,$2,$3,$4,$5,'pending','incremental',$6)`,[result.story.id,projectId,change.epicId,epic.number,key,snapshot]);
      result.next='story_plan_review';
      result.state='story_created';
    }
    if(approve&&row.evidence.origin==='architecture'){
      const baseline=await require('./bootstrap/state.cjs').approved(db,projectId,'stack-manifest',{allowStale:true});
      if(!baseline)throw Error('Architecture follow-up requires an approved baseline');
      result.next='bootstrap_revision_review';
      result.bootstrapReview={findingId:row.body.findingId,baselineId:baseline.id,scope:row.decision==='doc_is_wrong'?'documentation':'stage',evidence:row.evidence};
    }
    if(approve&&!corrective&&row.decision==='fix'&&row.evidence.origin!=='architecture'){
      if(!change?.epicId||!change?.targetKey)throw Error('Choose a created story and proposed change for this fix');
      const {rows:[target]}=await db.query(`SELECT tracker_wp_id FROM pm_planning.stories WHERE project_id=$1 AND epic_id=$2
        AND story_key=$3 AND state='created'`,[projectId,change.epicId,change.targetKey]);
      const relevant=[row.evidence.a,row.evidence.b].some(fact=>fact?.sourceType==='story'&&String(fact.sourceId)===target?.tracker_wp_id);
      if(!target||!relevant)throw Error('The selected story is not supported by the reconciliation evidence');
      result.proposal=await require('./planning-effects.cjs').proposeChange(pool,{projectId,epicId:change.epicId},
        {...change,actor,key:'recon:'+decisionId,epoch:mode.epoch,rationale:notes},db);
    }
    if(approve&&row.decision==='doc_is_wrong'&&row.evidence.origin!=='architecture'){
      const candidates=[row.evidence.a,row.evidence.b].filter(fact=>['doc','spec','approved_doc'].includes(fact?.sourceType));
      if(!candidates.length)throw Error('No documentation source was cited');
      result.documents=candidates.map(fact=>({id:fact.sourceId,url:fact.sourceUrl,revisionHash:fact.sourceHash}));
    }
    await db.query(`INSERT INTO pm_planning.operations(id,project_id,parent_id,kind,idempotency_key,request_hash,status,max_attempts,result_ref,finished_at)
      VALUES ($1,$2,$3,'recon_followup_review',$4,$5,'succeeded',1,$6,now())`,[id,projectId,decisionId,identity,digest,result]);
    await db.query(`UPDATE pm_planning.event_outbox SET status='sent',sent_at=now(),owner_token=NULL,lease_until=NULL
      WHERE id=$1`,[row.id]);
    await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after,reason)
      VALUES ($1,$2,'user',$3,'review_recon_followup','recon_decision',$4,$5,$6)`,[projectId,id,actor,decisionId,result,notes]);
    return result;
  });
}

module.exports.listReconFollowups=listReconFollowups;
module.exports.approveReconFollowup=approveReconFollowup;

async function documentationFollowup(db,project,operationId,key){
  const {rows:[operation]}=await db.query(`SELECT result_ref FROM pm_planning.operations
    WHERE id=$1 AND project_id=$2 AND kind='recon_followup_review' AND status='succeeded'`,[operationId,project.id]);
  const result=operation?.result_ref,run=project.content.documentation;
  const sourceId=run?.exports?.[key];
  const candidate=result?.documents?.find(item=>item.id===sourceId);
  const approved=run?.artifacts?.[key]?.[(run.approved?.[key]??0)-1];
  const current=run?.artifacts?.[key]?.at(-1);
  if(result?.state!=='approved_for_review_flow'||result?.next!=='documentation_revision_review'||!candidate||
    !approved||approved!==current||hash(approved.body)!==candidate.revisionHash)
    throw Error('The cited approved document changed; review reconciliation again');
  return {key,note:result.notes,sourceOperation:operationId};
}
module.exports.documentationFollowup=documentationFollowup;

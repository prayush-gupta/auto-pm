const desk=require('./live-desk.cjs'),commands=require('./live-desk-commands.cjs'),{safeText,hash}=require('./live-desk-contracts.cjs');
function documentPreview(text){return safeText(text,1048576).replace(/```(?:json|jsonc|json5)\b[\s\S]*?```/gi,'Structured details are available in the authoritative project review.');}
function preview(candidate){
 const sections=['# '+candidate.stage.replaceAll('_',' ')+' review','This is the saved review snapshot. Complete any specialist coverage checks in Project Foundation before approval.','Review version: '+candidate.revision];
 for(const a of candidate.artifacts){
  sections.push('## '+a.logical_id.replaceAll('-',' '));const value=a.content;
  if(typeof value==='string')sections.push(value);
  else if(value?.pages){for(const [title,text] of Object.entries(value.pages))if(typeof text==='string')sections.push('### '+title,documentPreview(text));}
  else if(typeof value?.markdown==='string')sections.push(documentPreview(value.markdown));
  else if(typeof value?.text==='string')sections.push(documentPreview(value.text));
  else {for(const key of ['summary','purpose','overview','outcome'])if(typeof value?.[key]==='string')sections.push(value[key]);sections.push('Full structured deliverable is available in the existing project review.');}
 }
 return safeText(sections.join('\n\n'),1048576);
}
async function sync(pool,projectId){
 if(!(await pool.query("SELECT to_regclass('pm_planning.bootstrap_attempts') AS installed")).rows[0].installed)return;
 const stages=(await pool.query("SELECT a.id FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id JOIN pm_workspace.features p ON p.id=r.project_id WHERE r.project_id=$1 AND r.id::text=p.content->'bootstrap'->>'runId' AND a.status='awaiting_approval' AND NOT EXISTS(SELECT 1 FROM pm_planning.bootstrap_attempts later WHERE later.run_id=a.run_id AND later.stage=a.stage AND later.attempt>a.attempt) ORDER BY a.created_at LIMIT 30",[projectId])).rows;
 for(const stage of stages){
  const c=await require('./bootstrap/state.cjs').candidate(pool,projectId,stage.id),artifactId='bootstrap-stage:'+c.id,content=preview(c);
  let saved=(await pool.query('SELECT version,content_hash FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 ORDER BY version DESC LIMIT 1',[projectId,artifactId])).rows[0];
  if(saved?.content_hash!==hash(content)){try{saved=await desk.saveArtifact(pool,projectId,{id:artifactId,parent_version:saved?.version||0,activity_id:'bootstrap-review:'+c.id,content,content_kind:'markdown'},'bootstrap');}catch{saved=(await pool.query('SELECT version,content_hash FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 ORDER BY version DESC LIMIT 1',[projectId,artifactId])).rows[0];if(saved?.content_hash!==hash(content))throw Error('Review snapshot changed');}}
  if(c.progress?.publicationRevision===c.revision)for(const [label,page] of Object.entries(c.progress.publication||{})){if(!/^[a-f0-9-]{36}$/i.test(page.id||''))continue;await pool.query('INSERT INTO pm_live.artifact_publications(project_id,id,version,outline_id,label,outline_revision) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[projectId,artifactId,saved.version,page.id,safeText(label,200),Number.isSafeInteger(page.revision)?page.revision:null]);}
  const actionId='bootstrap-review:'+c.id+':'+c.revision;
  await desk.ingest(pool,{event_uid:actionId,project_id:projectId,activity_id:'bootstrap-review:'+c.id,source:'bootstrap',type:'approval.requested',run_id:c.run_id,payload:{action_id:actionId,question:'Review '+c.stage.replaceAll('_',' '),context:'Approval applies to this exact saved stage revision. Existing mandatory checks still apply.',artifact_id:artifactId,artifact_version:saved.version}});
  await pool.query("UPDATE pm_live.actions SET status='superseded' WHERE project_id=$1 AND activity_id=$2 AND id<>$3 AND status IN ('open','submitted')",[projectId,'bootstrap-review:'+c.id,actionId]);
  const a=(await pool.query('SELECT status FROM pm_live.actions WHERE project_id=$1 AND id=$2',[projectId,actionId])).rows[0];
  if(a?.status==='open')await commands.context(pool,projectId,actionId,{handler:'native',checkpoint:{kind:'bootstrap_review',attempt_id:c.id,revision:c.revision,run_id:c.run_id}});
 }
 await pool.query(`UPDATE pm_live.actions a SET status=CASE WHEN s.status='approved' THEN 'resolved' ELSE 'superseded' END,updated_at=now() FROM pm_planning.bootstrap_attempts s WHERE a.project_id=$1 AND a.activity_id='bootstrap-review:'||s.id::text AND a.status IN ('open','submitted') AND s.status<>'awaiting_approval'`,[projectId]);
}
async function apply(pool,row,submit){
 const {attempt_id,revision,run_id}=row.checkpoint;
 if(!['approve','reject','request_changes'].includes(row.kind))throw Error('Unsupported review decision');
 const c=await require('./bootstrap/state.cjs').candidate(pool,row.project_id,attempt_id);
 if(c.revision!==revision)throw Error('Stage revision changed');
 const current=(await pool.query("SELECT content->'bootstrap'->>'runId' AS run FROM pm_workspace.features WHERE id=$1",[row.project_id])).rows[0];
 const newer=(await pool.query('SELECT 1 FROM pm_planning.bootstrap_attempts WHERE run_id=$1 AND stage=$2 AND attempt>$3',[c.run_id,c.stage,c.attempt])).rowCount;
 if(current?.run!==c.run_id||newer)throw Error('A newer review superseded this stage');
 const decision=row.kind==='approve'?'approve':'reject';
 const result=await require('./bootstrap/state.cjs').decide(pool,row.project_id,attempt_id,revision,decision,row.actor,row.payload.response||'Reviewed exact saved version in Live Execution Desk');
 if(decision==='approve'&&result.architecturePattern)await require('./bootstrap/publication.cjs').publish(pool,row.project_id,attempt_id);
 if(submit)await require('./bootstrap/automation.cjs').advance(pool,row.project_id,row.actor,run_id,submit,{retry:decision==='reject'});
 return 'The exact stage revision was '+(decision==='approve'?'approved':'returned for revision')+' through the existing project review.';
}
module.exports={sync,apply,preview};

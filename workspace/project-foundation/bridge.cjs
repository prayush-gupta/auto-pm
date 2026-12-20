'use strict';
// Entry points for the hierarchy and bootstrap transactions. Never take a
// parent, approval actor or repository list from a Feature request body.
const {read,commit}=require('./service.cjs');
const {check,digest}=require('./revision.cjs');
const {assess}=require('./lifecycle.cjs');
const {discover}=require('./discovery.cjs');

function model(project,ask){
 return (instruction,input,schema)=>require('../bootstrap/architecture.cjs')
  .infer(project,instruction,input,schema,undefined,ask);
}

async function parent(db,featureId,write=false){
 const {rows:[feature]}=await db.query(`SELECT parent_project_id AS id FROM pm_workspace.features
 WHERE id=$1 AND content->'archived' IS DISTINCT FROM 'true'::jsonb`,[featureId]);
 check(feature?.id,'Active Feature required');
 const row=await read(db,feature.id,write);
 check(!row.archived_at&&!row.state.migrationPending,'Project unavailable or awaiting migration');
 return {id:feature.id,row};
}

async function planning(db,featureId){
 const {id,row}=await parent(db,featureId);
 check(!row.state.discovery,'Complete discovery before planning');
 const {head,components,work,uncertainties,plans}=row.state;
 return {projectId:id,head,components,uncertainties,plans:plans.map(p=>({
   featureId:p.featureId,keys:p.keys,...(p.featureId===featureId?{manifestId:p.manifestId,reviewId:p.reviewId,reassess:p.reassess}:{} )
  })),
  work:work.map(w=>{
   const {key,status,revision,publication:r}=w;
   const destination=Number(row.tracker_project_id);
   const published=!!r&&w.projectId===id&&Number.isSafeInteger(r.trackerId)&&r.trackerId>0&&
    Number.isSafeInteger(destination)&&destination>0&&w.destination===destination&&
    r.destination===destination&&r.bindingRevision===row.binding_revision&&!!r.digest;
   return {key,status,revision,published,unresolved:!!r&&!published};
  })};
}

// Prepare outside the approval transaction. Save returned content with
// put('foundation-impact', content, [manifest.id]) in the architecture attempt.
async function prepare(db,p,manifest,requirements,ask){
 const {id,row}=await parent(db,p.id);
 check(manifest.content.projectId===p.id&&digest(manifest.content)===manifest.content_hash,'Manifest scope mismatch');
 check(row.state.head||manifest.content.mode==='greenfield','Approve brownfield discovery first');
 const {rows}=await db.query('SELECT id FROM pm_workspace.features WHERE parent_project_id=$1',[id]);
 const command=await assess(model(p,ask),row.state,p.id,manifest.content_hash,requirements.content,manifest.content,rows);
 const event=require('./lifecycle.cjs').apply(structuredClone(row.state),command,{id,features:rows.map(f=>({...f,content:{}}))});
 return {command,digest:event.proposal.digest};
}

// Call in the transaction that publishes the architecture for review.
async function submit(db,featureId,actor,impact){
 const {id,row}=await parent(db,featureId,true);
 const {command,digest:expected}=impact.content;
 check(command.type==='propose'&&command.featureId===featureId,'Impact scope mismatch');
 const draft=await commit(db,id,row,actor,row.version,command);
 check(draft.event.proposal.digest===expected,'Reviewed architecture changed');
 return draft;
}

// Run after journey.save and before the surrounding transaction commits.
async function decide(db,featureId,record,impact){
 check(record.gate==='bootstrap:architecture'&&record.artifacts.includes(impact.id),'Impact artifact required');
 const {id,row}=await parent(db,featureId,true);
 const expected=impact.content.digest;
 check(row.state.drafts.some(d=>d.featureId===featureId&&d.digest===expected),'Review current proposal');
 return commit(db,id,row,record.actor,row.version,{
  type:record.status==='approved'?'approve':'reject',digest:expected,approvalKey:record.id,reason:record.rationale});
}

function analysis({loadSources,loadModelContext,ask,runner}){
 return async function analyse(db,id,context){
  const {rows}=await db.query('SELECT repository_id FROM pm_workspace.project_repositories WHERE project=$1 ORDER BY repository_id',[id]);
  const sources=await loadSources(db,id,context);
  const project=await loadModelContext(db,id,context);
  check(project.id===id&&sources.every(s=>s.projectId===id),'Source scope mismatch');
  return discover({repositories:rows.map(r=>r.repository_id),sources:sources.map(s=>({...s,revision:digest(s.text)})),
   runner:runner||require('../bootstrap/engine.cjs').runner,infer:model(project,ask)});
 };
}

async function migrationPreview(db,id){
 const {rows:[project]}=await db.query('SELECT shared_foundation_feature_id AS producer FROM pm_workspace.projects WHERE id=$1',[id]);
 check(project,'Unknown Project');
 const {rows:features}=await db.query('SELECT id,content FROM pm_workspace.features WHERE parent_project_id=$1 ORDER BY id',[id]);
 return require('./migration.cjs').preview({id,features,producer:project.producer});
}
module.exports={parent,planning,prepare,submit,decide,analysis,migrationPreview};

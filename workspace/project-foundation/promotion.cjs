'use strict';
const {digest,check,establish}=require('./revision.cjs');
const {fromManifest,markdown}=require('./impact.cjs');
const {read,persist}=require('./service.cjs');

// The Feature decision and its published pages are the durable input. A retry
// re-reads that decision. Nothing here can create or amend a human approval.
async function reconcile(control,featureId,parentId,candidate,record,actorId){
 const docs=candidate.artifacts.find(a=>a.logical_id==='foundation-documentation');
 const page=docs?.content.pages?.['Foundation Impact'];
 if(!page)return;
 const manifest=candidate.artifacts.find(a=>a.logical_id==='stack-manifest');
 const ref=candidate.approval_reference;
 check(candidate.stage==='architecture'&&candidate.status==='approved'&&record.status==='approved'&&
  record.gate==='bootstrap:architecture'&&record.id===ref?.key&&ref.project===featureId&&
  ref.revision===candidate.revision&&record.revision===candidate.revision&&record.actor&&record.at,
  'Approved architecture decision required');
 const receipt=candidate.progress.publication?.['Foundation Impact'];
 const marker='Auto-PM Bootstrap: '+candidate.id+' '+candidate.revision+'\n\n';
 const pattern=candidate.artifacts.some(a=>a.logical_id==='architecture-pattern-recommendation');
 const captions=pattern?['Proposed architecture baseline. Review and approve in auto-pm.\n\n','Approved architecture baseline.\n\n']:[''];
 check(captions.some(caption=>digest(marker+caption+page)===receipt?.hash),
  'The Foundation Impact publication receipt is incomplete. Reconcile this exact review and retry.');
 check(receipt?.id&&candidate.progress.publicationRevision===candidate.revision&&
  docs.content.manifestHash===manifest.content_hash&&manifest.content.projectId===featureId,
  'Publish this exact architecture and Foundation impact for review');
 const row=await read(control,parentId,true),state=row.state;
 const {rows:[feature]}=await control.query(`SELECT f.id,f.content->'settings' AS settings,
 f.content->'approvals'->($3::text) AS decision,f.content->'bootstrap'->'approvedArtifacts'->'stack-manifest' AS manifest,
 f.content->'bootstrap'->'approvedArtifacts'->'foundation-documentation' AS docs
 FROM pm_workspace.features f JOIN pm_workspace.users u ON u.identity_id=$4 AND u.login=$5
 WHERE f.id=$1 AND f.parent_project_id=$2 AND f.workspace_id=$6 AND u.identity_type='human'
 AND u.lifecycle='active' AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb FOR SHARE OF f`,
 [featureId,parentId,record.id,actorId,record.actor,row.workspace_id]);
 check(feature&&digest(feature.decision)===digest(record),'Human approval identity or Project scope changed');
 const previous=state.plans.find(p=>p.approvalId===record.id&&p.featureId===featureId);
 if(previous)return previous;
 for(const [approved,artifact] of [[feature.manifest,manifest],[feature.docs,docs]]){
  check(approved?.id===artifact.id&&record.artifacts.includes(artifact.id)&&approved.hash===artifact.content_hash&&
   digest(approved.content)===artifact.content_hash&&digest(artifact.content)===artifact.content_hash,
   'The approved architecture was superseded. Reassess the current Feature.');
 }
 check(!state.migrationPending&&!state.discovery,'Resolve baseline review first');
 const review=fromManifest({id:featureId,content:{settings:feature.settings},projectFoundation:{...state,projectId:parentId}},manifest.content);
 check(markdown(review)===page,'Project Foundation changed. Reassess and review the architecture again.');
 const shared=review.command.items.filter(i=>i.kind!=='feature-specific');
 check(!shared.some(i=>i.kind==='conflict')&&(state.head||shared.length),'Resolve the shared architecture before promotion');
 const changes=shared.filter(i=>i.kind!=='reuse');
 const approval={key:record.id,actor:record.actor,actorId,at:record.at,revision:record.revision,
  manifestId:manifest.id,manifestHash:manifest.content_hash,reviewId:docs.id,reviewHash:docs.content_hash,receipt};
 const event={type:'architecture-promoted',approval,proposal:review.command};
 if(changes.length)event.revision=establish(state,{id:parentId},{origin:featureId,changes,
  summary:review.command.summary,approval,evidence:review.command.items});
 const plan={projectId:parentId,featureId,revision:state.head,digest:review.digest,approvalId:record.id,
  manifestId:manifest.id,reviewId:docs.id,keys:shared.map(i=>i.key),
  dependencies:shared.map(({key,componentIds})=>({key,componentIds}))};
 state.plans.push(plan);
 await persist(control,parentId,actorId,row.version,state,{...event,plan});
 return plan;
}
module.exports={reconcile};

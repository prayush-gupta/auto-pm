'use strict';
// Import only already accepted observations for a published Project task.
// The caller supplies a work identity, never a verdict, SHA or QA result.
const {transaction}=require('../iam/transaction.cjs');
const {authentication,evaluate}=require('../iam/policy.cjs');
const {digest,check}=require('./revision.cjs');
const {read,persist}=require('./service.cjs');
const execution=require('../foundation-execution.cjs');
function accepted(feature,work,now){
 const state=feature.content.foundationExecution;
 const wp=work.publication.trackerId;
 const matches=state.nodes.filter(n=>n.kind==='foundation'&&n.executable&&!n.superseded&&String(n.receipt?.trackerId)===String(wp));
 check(matches.length===1,'An exact published Foundation implementation is required');
 const node=matches[0],receipt=node.integration;
 execution.gate(feature,node.id);
 check(!state.authorityHeld&&state.runnerEpoch&&state.state==='Ready'&&node.receipt.baseline?.project===work.destination,
  'Implementation held or awaiting current validation');
 const gate=feature.content.approvals?.[receipt?.approval];
 check(receipt?.accepted&&!receipt.invalidated&&receipt.qa?.verified===true&&receipt.readinessEpoch===state.epoch&&
  receipt.repository_id===state.repositoryId&&gate?.status==='approved'&&gate.gate==='gate2'&&gate.actor&&
  gate.head_sha===receipt.integration_sha&&String(gate.wp)===String(wp),'Current Gate 2 and accepted QA evidence required');
 const base=feature.content.settings?.baseSha;
 const validation=state.validations.filter(v=>v.sha===base&&v.epoch===state.epoch).at(-1);
 check(validation?.assurance==='Fully validated'&&validation.graphRevision===state.graphRevision&&
  validation.policyHash===execution.coverage(state.coverage)&&validation.at>=receipt.at&&validation.at<=now,
  'Refresh the exact implementation validation');
 return {node,receipt,gate,base,validation};
}
async function refresh({pool,load,context,id,body}){
 const actor=context.actorId;
 const scoped=run=>transaction(pool,async db=>{
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
  const auth=await load(context)(db,actor);
  const row=await read(db,id,true);
  const allowed=(operation,projectId)=>evaluate(auth,{operation,scope:{workspaceId:row.workspace_id,projectId}}).allowed;
  if(authentication(auth,false)||auth.identity.id!==actor||auth.serviceAuthority||!allowed('projects.create'))
   throw Object.assign(Error('Project management required'),{status:403});
  const work=row.state.work.find(w=>w.id===body.workId&&w.projectId===id);
  check(!work?.execution&&!row.state.migrationPending&&row.version===body.version&&work?.publication?.trackerId&&work.destination===Number(row.tracker_project_id)&&
   row.binding_revision===work.publication.bindingRevision,'Refresh Project work and delivery ownership');
  const visible=(await db.query('SELECT id FROM pm_workspace.features WHERE parent_project_id=$1 AND workspace_id=$2',[id,row.workspace_id])).rows
   .filter(f=>allowed('content.view',f.id)&&allowed('execution.output',f.id)).map(f=>f.id);
  const {rows}=await db.query(`SELECT f.id,f.content FROM pm_workspace.features f
    JOIN pm_workspace.project_repositories repo ON repo.project=f.parent_project_id
      AND repo.repository_id=f.content->'foundationExecution'->>'repositoryId'
    WHERE f.parent_project_id=$1 AND f.workspace_id=$2 AND f.id=ANY($3::uuid[])
    AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(f.content->'foundationExecution'->'nodes') n
     WHERE n->'receipt'->>'trackerId'=$4) FOR SHARE OF f`,
    [id,row.workspace_id,visible,String(work.publication.trackerId)]);
  check(rows.length===1,'No unique accessible execution evidence for this Project task');
  return run(db,row,work,rows[0]);
 });
 const snapshot=await scoped((db,row,work,feature)=>({feature,work}));
 const {feature,work}=snapshot;
 const now=Date.now();
 const {receipt,gate,base,validation}=accepted(feature,work,now);
 const controller=require('../foundation-controller.cjs');
 const result=await controller.admission(null,feature,work.publication.trackerId,{base,now});
 const state=feature.content.foundationExecution;
 const proof=await controller.runner('POST','base-proof',{repositoryId:state.repositoryId,base,
  target:result.proof.target,prerequisites:[receipt],validatedSource:validation.validationSourceSha||base,
  invalidations:state.invalidations,epoch:state.epoch});
 check(proof.base===base&&proof.target===result.proof.target&&proof.target,'Repository target mismatch');
 const ready=execution.verifiedReadiness(state,{...proof,outputIntegrityVerified:true},Date.now());
 check(ready.validUntil>Date.now(),'Revalidate the retained baseline');
 const evidence={workId:work.id,projectId:id,sourceId:feature.id,status:'ready',base,branch:feature.content.settings.baseBranch||'main',
  repositoryId:state.repositoryId,validUntil:ready.validUntil,target:proof.target,accepted:true,
  qa:{verified:true},gate2:{id:gate.id,wp:gate.wp,status:gate.status,gate:gate.gate,head_sha:gate.head_sha},
  integration_sha:receipt.integration_sha,evidenceRevision:digest({receipt,gate,validation,epoch:state.runnerEpoch,proof})};
 return scoped(async(db,row,current,live)=>{
  check(live.id===feature.id&&digest(live.content)===digest(feature.content),'Execution changed during verification');
  accepted(live,current,Date.now());
  const event=require('./integration.cjs').observe(row.state,{type:'observe',status:'verified',workId:current.id,evidence},{id});
  return persist(db,id,actor,row.version,row.state,event);
 });
}
module.exports={accepted,refresh};

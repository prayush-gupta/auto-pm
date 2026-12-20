'use strict';

const foundation=require('./foundation-execution.cjs');

const lock=(db,projectId)=>db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['shared-foundation:'+projectId]);
async function current(db,featureId){
 const {rows:[row]}=await db.query('SELECT * FROM iam.shared_foundation_evidence($1)',[featureId]);
 return row;
}

async function pin(db,featureId){
 const row=await current(db,featureId);
 if(!row?.active)throw Error('Shared Foundation Project or Feature is unavailable.');
 if(!row.producer_id)throw Error('Select a Project Foundation producer before starting shared Foundation planning.');
 if(row.producer_consuming)throw Error('The selected Foundation producer cannot itself consume shared Foundation.');
 if(row.producer_id===featureId)throw Error('The Foundation producer cannot consume its own Foundation.');
 return {projectId:row.project_id,producerFeatureId:row.producer_id,bindingRevision:row.binding_revision};
}

function selection(row,featureId,pinned){
 if(!row||row.project_id!==pinned.projectId||row.producer_id!==pinned.producerFeatureId||
    row.binding_revision!==pinned.bindingRevision||row.producer_id===featureId)
  return 'Shared Foundation selection changed. Regenerate and review the development plan.';
 if(!row.active||row.producer_consuming)return 'The selected Foundation producer or Project is unavailable.';
 return null;
}

async function assertSelection(db,featureId,pinned){
 const reason=selection(await current(db,featureId),featureId,pinned);
 if(reason)throw Error('STALE: '+reason);
}

async function status(db,p,pinned,{base=p.content.settings?.baseSha,runner,tracker,now=Date.now()}={}){
 const {producerFeatureId,bindingRevision}=pinned;
 const result=(status,reason,evidenceRevision=null)=>({status,reason,producerFeatureId,bindingRevision,evidenceRevision});
 const row=await current(db,p.id),changed=selection(row,p.id,pinned);
 if(changed)return result('stale',changed);
 if(!producerFeatureId)return result('not_ready','Select a Project Foundation producer and regenerate the development plan.');
 const s=row.execution,manifest=row.manifest;
 if(!s||!manifest||!foundation.active({content:{foundationExecution:s}})||
    s.authorityHeld||!s.runnerEpoch||s.migration.state!=='active'||s.configurationBlocker||s.drift?.length||s.state==='Revoked')
  return result('not_ready','Producer Foundation authority is held or incomplete.');
 const {repositoryId,baseBranch='main'}=p.content.settings||{};
 if(!s.repositoryOwned||repositoryId!==s.repositoryId||repositoryId!==row.producer_repository||baseBranch!==row.producer_branch||!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(base||''))
  return result('not_ready','Select a compatible Project-owned repository, branch and exact base.');
 let policyHash;
 try{policyHash=foundation.coverage(s.coverage);}catch{return result('not_ready','Producer coverage requires current review.');}
 if(s.coverage.baselineId!==manifest.id||s.coverage.baselineHash!==manifest.hash)
  return result('stale','Producer architecture changed. Verify the current Foundation baseline.');
 const validation=s.validations.filter(v=>v.sha===base&&v.epoch===s.epoch).at(-1);
 if(!validation)return result('not_ready','Producer has no verified validation for the selected base.');
 if(validation.repositoryId!==repositoryId||validation.graphRevision!==s.graphRevision||validation.policyHash!==policyHash)
  return result('stale','Producer validation belongs to an earlier graph or coverage revision.');
 const producer={id:producerFeatureId,content:{foundationExecution:s}};
 const nodes=s.nodes.filter(n=>n.kind==='foundation'&&n.executable&&!n.superseded);
 const required=[];
 try{
  foundation.gate(producer,s.root);
  for(const node of nodes){
   foundation.gate(producer,node.id);
   const receipt=node.integration;
   const approval=s.currentIntegrationApprovals?.[node.id];
   if(!receipt?.accepted||receipt.qa?.verified!==true||receipt.invalidated||receipt.repository_id!==repositoryId||
      approval?.wp!==String(node.receipt.trackerId)||approval?.sha!==receipt.integration_sha)
    return result('not_ready','Producer Foundation work needs accepted integration and QA evidence.');
   required.push({...receipt,scopeId:node.id,requirementIds:node.requirementIds||[]});
  }
 }catch{return result('not_ready','Producer Foundation scope needs current human approval and verified publication.');}
 const controller=require('./foundation-controller.cjs');
 const call=runner||controller.runner;
 try{
  const track=tracker||require('./planning-v2/publication.cjs').client({featureId:p.id});
  for(const node of [s.nodes.find(n=>n.id===s.root),...nodes])await controller.verifyProjection(node,track);
 }catch{return result('stale','The producer’s managed tracker scope could not be verified. Reconcile its publication.');}
 try{
  const target=await call('POST','repository-state',{repositoryId,branch:baseBranch});
  if(target.repositoryId!==repositoryId||target.branch!==baseBranch)throw Error('Repository target mismatch');
  const proof=await call('POST','base-proof',{repositoryId,base,target:target.sha,prerequisites:required,
   validatedSource:validation.validationSourceSha||validation.sha,epoch:s.epoch,
   invalidations:s.invalidations,recoveries:s.validations.filter(v=>v.epoch===s.epoch&&v.recoveryOf?.length)});
  if(proof.base!==base||proof.target!==target.sha)throw Error('Base proof mismatch');
  foundation.verifiedReadiness(s,{...proof,outputIntegrityVerified:true},now);
 }catch{return result('not_ready','Producer evidence is incompatible with the current repository base or target.');}
 if(foundation.hash((await current(db,p.id))??null)!==foundation.hash(row))
  return result('stale','Producer evidence changed during verification. Reload the Feature.');
 return result('ready',null,foundation.hash({pinned,manifest,repositoryId,baseBranch,epoch:s.epoch,
  runnerEpoch:s.runnerEpoch,validation,required}));
}

module.exports={lock,pin,assertSelection,status};

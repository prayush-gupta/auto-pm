'use strict';
const {digest,check,establish}=require('./revision.cjs');
function preview({id,features,producer}){
 const references=features.map(({id,content:c})=>({id,manifest:c.bootstrap?.manifest||c.bootstrap?.approvedArtifacts?.['stack-manifest']?.id,
  optedIn:c.bootstrap?.useSharedFoundation===true,
  consumer:c.bootstrap?.approvedArtifacts?.['shared-foundation-prerequisite']?.content,
  packages:Object.keys(c.bootstrap?.workPackages||{}),execution:c.foundationExecution&&
   {state:c.foundationExecution.state,epoch:c.foundationExecution.epoch,hash:digest(c.foundationExecution)}}));
 const candidates=references.filter(r=>!r.consumer&&(r.manifest||r.execution||r.packages.length));
 const feature=features.find(f=>f.id===producer);
 const manifest=feature?.content.bootstrap?.approvedArtifacts?.['stack-manifest'];
 const approvals=Object.values(feature?.content.approvals||{}).filter(a=>a.gate==='bootstrap:architecture'&&
  a.status==='approved'&&a.actor&&a.at&&a.artifacts?.includes(manifest?.id));
 const valid=producer&&candidates.length===1&&candidates[0].id===producer&&!candidates[0].optedIn&&manifest?.id&&
  manifest.content?.projectId===producer&&manifest.content.components?.length&&
  feature.content.bootstrap.manifest?.id===manifest.id&&feature.content.bootstrap.manifest.hash===manifest.hash&&
  digest(manifest.content)===manifest.hash&&approvals.length===1&&
  references.every(r=>!r.consumer?!r.optedIn:(r.consumer.projectId===id&&r.consumer.producerFeatureId===producer&&!r.execution));
 const action=valid?'promote':!producer&&!candidates.length&&!references.some(r=>r.consumer||r.optedIn)?'empty':'reconcile';
 const result={id,action,producer,references,...(valid?{approval:approvals[0],manifest}:{})};
 return {...result,digest:digest(result)};
}
function migrate(state,c,ctx){
 const report=preview(ctx);
 check(state.migrationPending&&report.digest===c.digest&&report.action!=='reconcile','Migration requires reconciliation');
 delete state.migrationPending;
 const event={type:'migrate',report};
 if(report.action==='promote'){
  const changes=report.manifest.content.components.map(x=>({key:x.id,description:x.name+' — '+x.technology,reason:x.responsibility}));
  check(new Set(changes.map(x=>x.key)).size===changes.length,'Duplicate legacy component');
  event.revision=establish(state,ctx,{changes,origin:ctx.producer,summary:'Imported approved architecture',
   approval:report.approval,evidence:report.manifest,existing:true});
 }
 return event;
}
module.exports={preview,migrate};

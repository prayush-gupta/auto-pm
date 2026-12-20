'use strict';
const {digest,check,establish,architectureApproval}=require('./revision.cjs');
const kinds=['reuse','extension','addition','modification','conflict','feature-specific'];
const string={type:'string'},list={type:'array',items:string};
const properties={kind:{type:'string',enum:kinds},key:string,description:string,reason:string,evidence:list,
 repositories:list,affected:list,compatibility:string,implementation:string,tests:string,migration:string,risks:string,dependencies:list};
const schema={type:'object',additionalProperties:false,required:['summary','items'],properties:{summary:string,
 items:{type:'array',items:{type:'object',additionalProperties:false,required:Object.keys(properties),properties}}}};
async function assess(infer,state,featureId,manifestHash,requirements,manifest,features){
 check(!state.discovery&&!state.migrationPending,'Resolve Project baseline first');
 const assessment=await infer('Classify every requirement against the Project baseline. Separate business logic from shared infrastructure. Reuse stable keys and pending work. Provide decisions, evidence, affected Feature IDs, compatibility, migration, regression tests and dependencies. Flag unresolved conflicts.',
  {base:state.head,components:state.components,work:state.work,plans:state.plans,requirements,manifest,features},schema);
 return {type:'propose',featureId,manifestHash,base:state.head,...assessment};
}
function propose(state,c,ctx){
 check(!state.discovery&&c.base===state.head&&c.manifestHash&&c.items.length&&c.summary.trim(),'Stale or incomplete assessment');
 const seen=new Set();
 for(const item of c.items){
  check(kinds.includes(item.kind)&&item.reason.trim()&&item.evidence.some(e=>e.trim())&&item.description.trim(),'Missing rationale or evidence');
  check(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(item.key)&&!seen.has(item.key),'Invalid or duplicate capability');
  seen.add(item.key);
  const prior=state.components.find(x=>x.key===item.key);
  check(item.affected.every(id=>ctx.features.some(f=>f.id===id)),'Foreign Feature');
  if(item.kind==='feature-specific'||item.kind==='conflict')continue;
  check(item.kind==='addition'?!prior:prior,'Capability classification mismatch');
  if(item.kind==='reuse')continue;
  check(prior?.description!==item.description&&item.tests.trim()&&item.implementation.trim()&&item.compatibility.trim()&&item.migration.trim()&&item.risks.trim(),'Incomplete or redundant change');
  check(!state.work.some(w=>w.key===item.key&&w.status!=='verified'),'Existing implementation pending');
 }
 const proposal={...c,projectId:ctx.id,previous:state.components};
 proposal.digest=digest(proposal);
 state.drafts=state.drafts.filter(x=>x.featureId!==c.featureId).concat(proposal);
 return {type:c.type,proposal};
}
function apply(state,c,ctx){
 if(c.type==='migrate')return require('./migration.cjs').migrate(state,c,ctx);
 if(['discover','correct','approveDiscovery'].includes(c.type))return require('./discovery.cjs').discovery(state,c,ctx);
 if(c.type==='observe')return require('./integration.cjs').observe(state,c,ctx);
 const proposal=state.drafts.find(x=>x.digest===c.digest);
 const feature=ctx.features.find(f=>f.id===(c.type==='propose'?c.featureId:proposal?.featureId));
 check(feature&&!feature.content.archived,'Feature unavailable');
 if(c.type==='propose')return propose(state,c,ctx);
 check(proposal&&!proposal.stale&&proposal.base===state.head,'Stale proposal');
 state.drafts=state.drafts.filter(x=>x!==proposal);
 if(c.type==='reject')return {type:c.type,proposal,reason:c.reason};
 check(c.type==='approve'&&!proposal.items.some(i=>i.kind==='conflict'),'Resolve architecture conflicts');
 const approval=architectureApproval(feature,proposal,c.approvalKey);
 check(approval.actor===ctx.actor,'Approval actor mismatch');
 const shared=proposal.items.filter(i=>i.kind!=='feature-specific');
 const changes=shared.filter(i=>i.kind!=='reuse');
 check(state.head||changes.length,'Initial shared architecture required');
 const event={type:c.type,proposal,approval};
 if(changes.length)event.revision=establish(state,ctx,{origin:feature.id,changes,summary:proposal.summary,approval,evidence:proposal.items});
 state.plans.push({projectId:ctx.id,featureId:feature.id,revision:state.head,digest:proposal.digest,keys:shared.map(i=>i.key)});
 return event;
}
// Bind the existing architecture model's structured assessment to the exact
// manifest. No model call or database mutation occurs during this check.
function reviewedImpact(project,manifest,assessment){
 const baseline=project.projectFoundation;
 check(baseline.head||manifest.mode==='greenfield','Review existing architecture in Project Foundation first');
 const keys=new Set(manifest.components.map(c=>c.id));
 for(const item of assessment.items){
  check(item.componentIds.length&&item.componentIds.every(id=>keys.has(id)),'Unknown impact component');
  item.affected=[...new Set((baseline.plans||[]).filter(p=>p.keys.includes(item.key)).map(p=>p.featureId))];
 }
 for(const r of manifest.foundationRequirements.filter(r=>r.mandatory&&r.discovery!=='not_applicable')){
  check(assessment.items.some(i=>i.kind!=='feature-specific'&&i.componentIds.includes(r.componentId)),'Missing impact for '+r.id);
 }
 const command={type:'propose',featureId:project.id,manifestHash:digest(manifest),base:baseline.head,
  summary:assessment.summary,items:assessment.items};
 const projection={...structuredClone(baseline),drafts:[]};
 const features=[...(baseline.plans||[]).map(p=>({id:p.featureId})),{id:project.id}];
 const {proposal}=propose(projection,command,{id:baseline.projectId,features});
 return {command,digest:proposal.digest};
}
function reviewSchema(){
 const result=structuredClone(schema);
 const item=result.properties.items.items;
 item.required.push('componentIds');
 item.properties.componentIds=list;
 return result;
}
module.exports={apply,assess,reviewedImpact,reviewSchema};

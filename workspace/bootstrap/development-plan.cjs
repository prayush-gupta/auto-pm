'use strict';
const contracts=require('./contracts.cjs'),architecture=require('./architecture.cjs'),state=require('./state.cjs');
const {hash}=require('../planning-modes.cjs');
const {partition,canSplit}=require('../inference-orchestrator.cjs');
function dependencySchema(plan,targets){
 const items=[...plan.foundation,...plan.features],foundation=new Set(plan.foundation.map(i=>i.id));
 const properties=Object.fromEntries((targets||items).map(item=>{
  const allowed=items.filter(other=>other.id!==item.id&&(!foundation.has(item.id)||foundation.has(other.id))).map(other=>other.id);
  return [item.id,{type:'array',maxItems:allowed.length,uniqueItems:true,items:allowed.length?{type:'string',enum:allowed}:{type:'string'}}];
 }));
 return {type:'object',additionalProperties:false,required:['dependencies'],properties:{dependencies:{type:'object',additionalProperties:false,required:(targets||items).map(i=>i.id),properties}}};
}
async function bounded(rows,run,merge){
 if(rows.length<2)return run(rows);
 try{
  return await require('../model-retry.cjs').withRecovery(['PROMPT_CONTEXT_LIMIT','PROFILE_INPUT_TOO_LARGE','MODEL_INPUT_LIMIT','MODEL_OUTPUT_LIMIT'],()=>run(rows));
 }catch(error){
  if(!canSplit(error))throw error;
 }
 const [left,right]=partition(rows);
 return merge(await bounded(left,run,merge),await bounded(right,run,merge));
}
async function dependencies(project,plan,m,r,ask){
 // The approved task inventory is the input to this phase. Keep every possible
 // producer visible even when the response schema is split by consumer.
 const tasks=[...plan.foundation,...plan.features];
 const scope={...project,approvedPlanningUx:null};
 const results=Object.create(null);
 async function link(targets){
  const schema=dependencySchema(plan,targets);
  const partial=targets.length!==tasks.length;
  const describe=items=>partial?items.map(({id,title,outcome,componentIds})=>({id,title,outcome,componentIds})):items;
  const input={foundation:describe(plan.foundation),features:describe(plan.features),...(partial?{targetIds:targets.map(t=>t.id)}:{})};
  const check=value=>{
   contracts.validate(schema,value);
   const dependencies=Object.fromEntries(tasks.map(({id})=>[id,value.dependencies[id]??results[id]??[]]));
   applyDependencies(plan,{dependencies},m,r);
   return value;
  };
  const output=await architecture.infer(scope,'Assign dependencies to this already declared development plan. Return a dependencies object with exactly one property for '+(partial?'each targetIds entry':'EVERY supplied task ID')+'. Use only exact task IDs from the complete inventory, never titles, component IDs or requirement IDs. Use [] for independent tasks. Foundation can depend only on Foundation. Prefer earlier prerequisites. No self-dependencies or cycles. Do not create, rename or omit tasks.',input,schema,check,ask,'backlog');
  for(const item of targets)results[item.id]=output.dependencies[item.id];
  return output;
 }
 const links=await bounded(tasks,link,(a,b)=>({dependencies:{...a.dependencies,...b.dependencies}}));
 applyDependencies(plan,links,m,r);
 return links;
}
function applyDependencies(plan,value,manifest,requirements){
 contracts.validate(dependencySchema(plan),value);
 const link=item=>{
  const dependsOn=value.dependencies[item.id];
  if(new Set(dependsOn).size!==dependsOn.length)throw Error('Duplicate plan dependency: '+item.id);
  return {...item,dependsOn};
 };
 return contracts.validatePlan({...plan,foundation:plan.foundation.map(link),features:plan.features.map(link)},manifest,requirements);
}
function bindDecisions(plan,manifest){
 if(!manifest.patternBinding)return plan;
 const {decisionId,obligations}=manifest.patternBinding,scope=new Set(obligations.flatMap(o=>o.componentIds));
 const bind=item=>item.componentIds.some(id=>scope.has(id))?{...item,decisionIds:[...new Set([...item.decisionIds,decisionId])]}:item;
 return {...plan,foundation:plan.foundation.map(bind),features:plan.features.map(bind)};
}
function inventorySchema(m,r){
 // Each lane needs its own copy of the shared item and array definitions.
 const schema=JSON.parse(JSON.stringify(contracts.schemas.plan));
 const foundation=m.foundationRequirements.filter(row=>!['present_verified','not_applicable'].includes(row.discovery));
 for(const key of ['foundation','features']){
  const item=schema.properties[key].items.properties;
  item.id.pattern='^[A-Za-z][A-Za-z0-9_.-]{0,119}$';
  item.dependsOn={...item.dependsOn,maxItems:0};
  const choices={componentIds:m.components,decisionIds:m.decisions,requirementIds:key==='foundation'?foundation:[...m.foundationRequirements,...r.requirements]};
  for(const [field,rows] of Object.entries(choices)){
   const ids=[...new Set(rows.map(row=>row.id))];
   item[field]={...item[field],...(ids.length?{items:{type:'string',enum:ids}}:{maxItems:0})};
  }
  item.componentIds.minItems=1;
  if(key==='foundation'){
   if(!foundation.length)schema.properties.foundation.maxItems=0;
   else item.requirementIds.minItems=1;
  }
 }
 return schema;
}
async function generate(pool,project,attempt,requirements,manifest,discovery,ask){
 const refs=[manifest.id,requirements.id,discovery.id],m=manifest.content,r=requirements.content;
 const regenerate=attempt.feedback?.decision==='reject'&&attempt.progress?.feedbackApplied!==hash(attempt.feedback);
 const existing=(await state.candidate(pool,project.id,attempt.id)).artifacts;
 const coverage=m.foundationRequirements.filter(r=>r.mandatory&&(['missing','partial','unknown'].includes(r.discovery)||r.discovery==='present_unverified'&&m.patternBinding?.obligations.some(o=>o.requirementIds.includes(r.id)))).map(r=>({requirementId:r.id,componentId:r.componentId,text:r.text,decisionIds:m.patternBinding?.obligations.some(o=>o.requirementIds.includes(r.id))?[m.patternBinding.decisionId]:[]}));
 const schema=inventorySchema(m,r);
 let declared=!regenerate&&existing.find(a=>a.logical_id==='development-plan-items');
 if(declared)try{contracts.validatePlan(declared.content,m,r);}catch{declared=null;}
 const reuseLinks=Boolean(declared);
 if(!declared){
  const instruction='Create an architecture-aware development plan. This pass declares the complete task inventory ONLY: dependsOn MUST be [] for every item. List Foundation prerequisites first, then features, in intended execution order. Assign a distinct stable plan item ID to every task. Cover EVERY mandatoryFoundationCoverage entry in foundation with its exact requirementId in requirementIds, componentId in componentIds, and all decisionIds. Group related requirements without omitting any. Present-verified or inapplicable foundations require no implementation stories. Dependencies will be assigned separately from the declared IDs; never use component or requirement IDs as plan item IDs.';
  const base={discovery:{mode:discovery.content.mode,files:discovery.content.files,limitations:discovery.content.limitations},reviewFeedback:attempt.feedback||null};
  const requirementsInput=require('./patterns.cjs').designRequirements(r);
  const rows=[...coverage.map(item=>({gap:item})),...r.requirements.map(item=>({requirement:item}))];
  async function declare(part){
   const partial=part.length!==rows.length;
   const gaps=part.flatMap(row=>row.gap?[row.gap]:[]);
   const features=part.flatMap(row=>row.requirement?[row.requirement]:[]);
   const ids=new Set(gaps.map(gap=>gap.requirementId));
   const subset=partial?{...r,requirements:features}:r;
   const local=partial?{...m,foundationRequirements:m.foundationRequirements.filter(row=>ids.has(row.id)),
    ...(m.patternBinding?{patternBinding:{...m.patternBinding,obligations:m.patternBinding.obligations.map(o=>({...o,requirementIds:o.requirementIds.filter(id=>ids.has(id))}))}}:{})}:m;
   const contract=partial?inventorySchema(local,subset):schema;
   if(partial){
    if(!features.length)contract.properties.features.maxItems=0;
    else contract.properties.features.items.properties.requirementIds.minItems=1;
   }
   const input={mandatoryFoundationCoverage:gaps,requirements:{...requirementsInput,requirements:features},manifest:m,...base};
   const check=value=>{
    contracts.validate(contract,value);
    const checked=contracts.validatePlan(bindDecisions(value,m),local,subset);
    if(!partial)return checked;
    for(const req of features)if(!checked.features.some(item=>item.requirementIds.includes(req.id)))throw Error('Missing feature requirement '+req.id);
    // IDs are local to each independent response until the linking pass.
    const namespace='B'+rows.indexOf(part[0])+'_';
    for(const item of [...checked.foundation,...checked.features])item.id=namespace+item.id;
    return checked;
   };
   return architecture.infer(project,instruction+(partial?' This is one batch. Declare work ONLY for the supplied mandatoryFoundationCoverage and requirements.requirements. Cover each feature requirement ID in features. Other manifest entries are context only.':''),input,contract,check,ask,'backlog');
  }
  const plan=await bounded(rows,declare,(a,b)=>({foundation:[...a.foundation,...b.foundation],features:[...a.features,...b.features],milestones:[...new Set([...a.milestones,...b.milestones])]}));
  contracts.validate(schema,plan);
  contracts.validatePlan(plan,m,r);
  declared=await state.artifact(pool,project.id,attempt.id,'development-plan-items',plan,refs);
 }
 let linked=reuseLinks&&existing.find(a=>a.logical_id==='development-plan-links');
 if(linked){try{applyDependencies(declared.content,linked.content,m,r);}catch{linked=null;}}
 if(!linked){
  const links=await dependencies(project,declared.content,m,r,ask);
  linked=await state.artifact(pool,project.id,attempt.id,'development-plan-links',links,[...refs,declared.id]);
 }
 const plan=applyDependencies(declared.content,linked.content,m,r);
 const scoped=require('../project-foundation/planning.cjs').scopePlan(project,manifest,plan);
 return state.artifact(pool,project.id,attempt.id,'development-plan',scoped,[...refs,declared.id,linked.id]);
}
module.exports={generate,inventorySchema,dependencySchema,applyDependencies,bindDecisions};

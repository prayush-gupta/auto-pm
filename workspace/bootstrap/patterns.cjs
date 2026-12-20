'use strict';
// Catalog authority is the repository. Artifacts capture immutable review inputs.
const fs=require('node:fs'),path=require('node:path');
const {hash,transaction}=require('../planning-modes.cjs');
const str={type:'string',minLength:1,maxLength:6000},strings={type:'array',maxItems:80,items:str};
const object=properties=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
const list=items=>({type:'array',maxItems:80,items});
const choice=values=>({type:'string',enum:values});
const component=object({patternId:str,scope:choice(['system','components']),componentIds:strings});
const profile=object({profileId:str,justificationRequirementIds:strings,components:list(component),codeStructureStatus:choice(['none','deferred','selected']),integrationDataStatus:choice(['none','deferred','selected']),deployment:choice(['local','cloud','hybrid']),serverless:{type:'boolean'}});
const constraint=object({id:str,kind:choice(['forbid_pattern','require_pattern','forbid_capability','require_capability','require_deployment','forbid_deployment','forbid_serverless','implementation_requirement','review_required']),value:str,known:{type:'boolean'},requirementIds:strings,sourceConstraintIndexes:list({type:'number',minimum:0}),rationale:str});
const scores=object(Object.fromEntries(['simplicity','team','domain','nfr','evolution'].map(k=>[k,object({known:{type:'boolean'},value:{type:'number',minimum:0,maximum:4},requirementIds:strings})])));
const assessment=object({profiles:list(object({profileId:str,scores,rationale:str,risks:strings,uncertainties:strings})),recommendedProfileId:{type:'string'},rejectedReasons:list(object({profileId:str,reason:str}))});
const binding=object({version:{type:'number',const:1},decisionId:str,adrNumber:{type:'number',minimum:1},supersedesDecisionId:{type:'string'},catalogHash:str,scoringHash:str,requirementsRevision:str,recommendationHash:str,selectedProfileId:str,obligations:list(object({obligationId:str,patternId:str,componentIds:strings,requirementIds:strings,target:choice(['repositoryStructure','infrastructure']),text:str,verification:str}))});
const validate=(schema,value)=>require('./contracts.cjs').validate(schema,value);
function load(){
 const catalog=JSON.parse(fs.readFileSync(path.join(__dirname,'pattern-catalog/catalog.json'),'utf8'));
 const scoring=JSON.parse(fs.readFileSync(path.join(__dirname,'pattern-catalog/scoring.json'),'utf8'));
 validateCatalog(catalog,scoring);return {catalog,scoring,catalogHash:hash(catalog),scoringHash:hash(scoring)};
}
function designRequirements({architectureConstraints,...content}){return content;}
// Profile selection needs compatibility rules, not later implementation obligations or audit prose.
// The complete catalog and constraint rationales remain pinned in architecture-pattern-inputs.
function proposalInput(requirements,snapshot,reviewFeedback=null){
 return {requirements:designRequirements(requirements),
  catalog:{...snapshot.catalog,entries:snapshot.catalog.entries.map(({catalogVersion,obligations,foundationImplications,...entry})=>entry)},
  constraints:snapshot.constraints.map(({rationale,...rule})=>rule),reviewFeedback};
}
function profileStatuses(p,catalog){
 const dimensions=new Map(catalog.entries.map(e=>[e.id,e.dimension]));
 return {...p,...Object.fromEntries([['codeStructureStatus','code_structure'],['integrationDataStatus','integration_data']].map(([key,dimension])=>[key,p.components.some(c=>dimensions.get(c.patternId)===dimension)?'selected':p[key]==='deferred'?'deferred':'none']))};
}
function constraintCatalog(catalog=load().catalog){
 return {catalogVersion:catalog.catalogVersion,entries:catalog.entries.map(({id,name,capabilities})=>({id,name,capabilities}))};
}
function validateCatalog(catalog,scoring){
 if(!catalog.catalogVersion||!Array.isArray(catalog.entries)||!catalog.entries.length)throw Error('Invalid pattern catalog');
 const ids=new Set();for(const e of catalog.entries){
  if(!/^[a-z][a-z0-9-]*$/.test(e.id)||ids.has(e.id))throw Error('Invalid or duplicate catalog ID');ids.add(e.id);
  if(typeof e.requiresJustification!=='boolean'||e.catalogVersion!==catalog.catalogVersion||!['system_style','code_structure','integration_data'].includes(e.dimension)||!e.name)throw Error('Invalid catalog entry');
  for(const key of ['fitsWhen','doesNotFitWhen','consequences','compatibleWith','incompatibleWith','scopeOptions','capabilities','foundationImplications'])if(!Array.isArray(e[key])||e[key].some(v=>typeof v!=='string'||!v))throw Error('Invalid catalog '+key);
  if(!e.scopeOptions.length||e.scopeOptions.some(v=>!['system','components'].includes(v))||!Array.isArray(e.obligations)||!e.obligations.length)throw Error('Invalid catalog obligations or scopes');
  const obligations=new Set();for(const o of e.obligations){if(!/^[a-z][a-z0-9-]*$/.test(o.id)||obligations.has(o.id)||!['repositoryStructure','infrastructure'].includes(o.target)||o.applicability!=='selected_scope'||!o.text||!o.verification)throw Error('Invalid catalog obligation');obligations.add(o.id);}
 }
 for(const e of catalog.entries)for(const id of [...e.compatibleWith,...e.incompatibleWith])if(!ids.has(id)||id===e.id||e.compatibleWith.includes(id)&&e.incompatibleWith.includes(id))throw Error('Invalid catalog compatibility reference');
 if(!scoring.version||hash(Object.keys(scoring.criteria).sort())!==hash(Object.keys(scores.properties).sort())||Object.values(scoring.criteria).some(c=>!Number.isFinite(c.weight)||c.weight<0||!Array.isArray(c.anchors)||c.anchors.length!==5||c.anchors.some(a=>typeof a!=='string'||!a))||Object.values(scoring.criteria).reduce((a,c)=>a+c.weight,0)!==100||hash(scoring.tieBreak)!==hash(['simplicity','profileId']))throw Error('Invalid scoring configuration');
 return catalog;
}
function validateConstraints(facts,requirements,catalog){
 validate(list(constraint),facts);require('./contracts.cjs').unique(facts);
 const reqs=new Set(requirements.requirements.map(r=>r.id)),covered=new Set(),ids=new Set(catalog.entries.map(e=>e.id)),caps=new Set(catalog.entries.flatMap(e=>e.capabilities));
 for(const f of facts){
  if(!f.requirementIds.length&&!f.sourceConstraintIndexes.length)throw Error('Constraint requires pinned requirements evidence');
  if(f.requirementIds.some(id=>!reqs.has(id)))throw Error('Unknown constraint requirement reference');
  for(const n of f.sourceConstraintIndexes){if(!Number.isInteger(n)||!requirements.constraints[n])throw Error('Unknown constraint source index');covered.add(n);}
  if(f.kind.endsWith('_pattern')&&!ids.has(f.value)||f.kind.endsWith('_capability')&&!caps.has(f.value)||f.kind.endsWith('_deployment')&&!['local','cloud','hybrid'].includes(f.value))throw Error('Unknown constraint target');
  if(f.kind==='forbid_serverless'&&f.value!=='serverless')throw Error('Unknown serverless constraint target');
  if(f.kind==='review_required'&&f.known)throw Error('Unstructured mandatory constraint requires clarification');
 }
 for(let i=0;i<requirements.constraints.length;i++)if(!covered.has(i))throw Error('Mandatory constraint has no structured eligibility rule: '+i);
 return facts;
}
function validateProfile(p,catalog){
 validate(profile,p);const entries=new Map(catalog.entries.map(e=>[e.id,e])),seen=new Set();let primary=0;
 for(const c of p.components){
  const e=entries.get(c.patternId);if(!e||seen.has(c.patternId)||!e.scopeOptions.includes(c.scope))throw Error('Invalid profile pattern or scope');seen.add(c.patternId);
  if(c.scope==='system'&&c.componentIds.length||c.scope==='components'&&(!c.componentIds.length||new Set(c.componentIds).size!==c.componentIds.length))throw Error('Invalid profile component scope');
  if(e.dimension==='system_style'&&c.scope==='system')primary++;
 }
 if(primary!==1)throw Error('Exactly one primary system style required');
 for(const c of p.components){const e=entries.get(c.patternId);if(e.incompatibleWith.some(id=>seen.has(id)))throw Error('Incompatible profile combination');
  // An explicit compatibility list restricts supporting combinations; empty means no additional restriction.
  if(e.compatibleWith.length&&p.components.some(other=>other.patternId!==e.id&&!e.compatibleWith.includes(other.patternId)))throw Error('Unsupported catalog combination');}
 for(const [field,dimension] of [['codeStructureStatus','code_structure'],['integrationDataStatus','integration_data']])if((p[field]==='selected')!==p.components.some(c=>entries.get(c.patternId).dimension===dimension))throw Error('Supporting pattern status mismatch');
 if(p.serverless&&p.deployment==='local')throw Error('Serverless requires a cloud or hybrid deployment');
 return p;
}
function eligibility(p,facts,catalog,requirements){
 validateProfile(p,catalog);const patterns=new Set(p.components.map(c=>c.patternId)),capabilities=new Set(catalog.entries.filter(e=>patterns.has(e.id)).flatMap(e=>e.capabilities));
 const failures=[],unknown=[];
 if((p.serverless||catalog.entries.some(e=>patterns.has(e.id)&&e.requiresJustification))&&!p.justificationRequirementIds.length)failures.push('complexity-evidence-required');
 // A style usable both globally and locally must justify covering the whole product.
 for(const part of p.components){
  const entry=catalog.entries.find(e=>e.id===part.patternId);
  if(entry.dimension!=='system_style'||!entry.scopeOptions.includes('components'))continue;
  if(!requirements?.requirements.length||part.scope==='system'&&requirements.requirements.some(r=>!p.justificationRequirementIds.includes(r.id)))
   failures.push('incomplete-system-coverage:'+entry.id);
 }
 if(requirements&&p.justificationRequirementIds.some(id=>!requirements.requirements.some(r=>r.id===id)))failures.push('unknown-justification-requirement');
 for(const f of facts){if(!f.known||f.kind==='review_required'){unknown.push(f.id);continue;}
  const fail=f.kind==='forbid_pattern'?patterns.has(f.value):f.kind==='require_pattern'?!patterns.has(f.value):f.kind==='forbid_capability'?capabilities.has(f.value):f.kind==='require_capability'?!capabilities.has(f.value):f.kind==='require_deployment'?p.deployment!==f.value:f.kind==='forbid_deployment'?p.deployment===f.value:f.kind==='forbid_serverless'?p.serverless:false;
  if(fail)failures.push(f.id);
 }
 return {eligible:!failures.length&&!unknown.length,failures,unknown};
}
function scopeReview(profile,catalog,requirements){
 const specialized=profile.components.filter(part=>catalog.entries.some(e=>e.id===part.patternId&&e.dimension==='system_style'&&e.scopeOptions.includes('components')));
 if(!specialized.length)return null;
 const schema=object({reviews:list(object({patternId:choice(specialized.map(p=>p.patternId)),requirementId:choice(requirements.requirements.map(r=>r.id)),fits:{type:'boolean'},reason:str}))});
 function check(value){
  validate(schema,value);
  for(const part of specialized){
   const rows=value.reviews.filter(row=>row.patternId===part.patternId);
   if(rows.length!==requirements.requirements.length||new Set(rows.map(r=>r.requirementId)).size!==rows.length||rows.some(r=>!r.reason.trim()))
    throw Error('Review each requirement exactly once per scoped style');
  }
  return value;
 }
 function eligible(value){
  const {reviews}=check(value);
  return specialized.every(part=>{
   const rows=reviews.filter(row=>row.patternId===part.patternId);
   return rows.length>0&&(part.scope==='system'?rows.every(row=>row.fits):rows.some(row=>row.fits&&profile.justificationRequirementIds.includes(row.requirementId)));
  });
 }
 return {schema,check,eligible};
}
// Review the actual topology independently of proposal IDs. A mismatch must
// return for revision before generating any engineering work or checks.
function topologyReview(profile,catalog,components){
 const styles=profile.components.filter(part=>catalog.entries.some(e=>e.id===part.patternId&&e.dimension==='system_style'&&e.scopeOptions.includes('components')));
 if(!styles.length)return null;
 const ids=components.map(c=>c.id);
 const schema=object({assignments:list(object({patternId:choice(styles.map(p=>p.patternId)),componentId:choice(ids),applies:{type:'boolean'},reason:str}))});
 schema.properties.assignments.minItems=schema.properties.assignments.maxItems=styles.length*ids.length;
 function check(value){
  validate(schema,value);
  for(const part of styles){
   const rows=value.assignments.filter(r=>r.patternId===part.patternId);
   if(rows.length!==ids.length||new Set(rows.map(r=>r.componentId)).size!==ids.length||rows.some(r=>!r.reason.trim()))
    throw Error('Review every topology component once for each scoped style');
  }
  return value;
 }
 function verify(value){
  for(const row of check(value).assignments){
   const part=styles.find(p=>p.patternId===row.patternId);
   if(row.applies!==(part.scope==='system'||part.componentIds.includes(row.componentId)))
    throw Error('Revise architecture scope for '+row.componentId+' and '+row.patternId+': '+row.reason);
  }
 }
 return {schema,check,verify,styles:catalog.entries.filter(e=>styles.some(p=>p.patternId===e.id))};
}
function assessmentSchema(eligible,requirements){
 const ids=eligible.map(profile=>profile.profileId),schema=structuredClone(assessment);
 schema.properties.profiles.minItems=ids.length;schema.properties.profiles.maxItems=ids.length;
 schema.properties.profiles.items.properties.profileId={type:'string',enum:ids};
 schema.properties.recommendedProfileId={type:'string',enum:['',...ids]};
 schema.properties.rejectedReasons.items.properties.profileId={type:'string',enum:ids};
 if(ids.length===1)schema.properties.rejectedReasons.maxItems=0;
 if(requirements){
  const evidence=requirements.requirements.map(r=>r.id);
  const unknown=object({known:{type:'boolean',enum:[false]},value:{type:'number',enum:[0]},requirementIds:{...strings,maxItems:0}});
  const criteria=schema.properties.profiles.items.properties.scores.properties;
  for(const key of Object.keys(criteria)){
   criteria[key]=evidence.length?{oneOf:[
    object({known:{type:'boolean',enum:[true]},value:{type:'number',enum:[0,1,2,3,4]},requirementIds:{...list(choice(evidence)),minItems:1}}),
    unknown
   ]}:unknown;
  }
 }
 return schema;
}
function rank(value,eligible,snapshot,requirements){
 // Model totals/order are untrusted hints and never enter the decision arithmetic.
 value=structuredClone(value);for(const key of ['total','totals','rank','ranking'])delete value[key];
 if(Array.isArray(value.profiles))for(const item of value.profiles)for(const key of ['total','totals','rank','ranking'])delete item[key];
 validate(assessment,value);if(value.profiles.length!==eligible.length||eligible.length>3)throw Error('Assess each eligible profile exactly once (at most three)');
 const ids=new Set(),reqs=new Set(requirements.requirements.map(r=>r.id));
 const ranked=value.profiles.map(item=>{
  if(ids.has(item.profileId)||!eligible.some(p=>p.profileId===item.profileId))throw Error('Unknown or duplicate assessed profile');ids.add(item.profileId);
  const selectedProfile=eligible.find(p=>p.profileId===item.profileId);validateProfile(selectedProfile,snapshot.catalog);if(selectedProfile.justificationRequirementIds.some(id=>!reqs.has(id)))throw Error('Unknown justification requirement reference');
  let weighted=0,complete=true;
  for(const [key,s] of Object.entries(item.scores)){
   if(!Number.isInteger(s.value)||s.requirementIds.some(id=>!reqs.has(id))||s.known&&!s.requirementIds.length||!s.known&&s.value!==0)throw Error('Invalid score or pinned evidence reference');
   if(!s.known)complete=false;else weighted+=s.value*snapshot.scoring.criteria[key].weight/4;
  }
  return {...item,profile:eligible.find(p=>p.profileId===item.profileId),total:complete?Math.round(weighted*100)/100:null,complete,uncertainties:[...new Set([...item.uncertainties,...Object.entries(item.scores).filter(([,s])=>!s.known).map(([k])=>'Unknown evidence for '+k)])]};
 });
 // Incomplete profiles have no total. Compare only criteria known for every
 // incomplete candidate, keeping historical snapshots on their original sort.
 const common=snapshot.scoring.compareSharedEvidence?Object.keys(snapshot.scoring.criteria).filter(key=>
  ranked.every(row=>row.complete||row.scores[key].known)):[];
 const comparable=row=>row.total??common.reduce((sum,key)=>sum+row.scores[key].value*snapshot.scoring.criteria[key].weight/4,0);
 ranked.sort((a,b)=>Number(b.complete)-Number(a.complete)||comparable(b)-comparable(a)||Number(b.scores.simplicity.known)-Number(a.scores.simplicity.known)||b.scores.simplicity.value-a.scores.simplicity.value||(a.profileId<b.profileId?-1:a.profileId>b.profileId?1:0));
 if(value.recommendedProfileId&&!ids.has(value.recommendedProfileId))throw Error('Model recommendation is not eligible');
 const unknown=value.rejectedReasons.filter(r=>!ids.has(r.profileId));
 if(unknown.length)throw Error('Architecture assessment rejected an unknown alternative: '+unknown.map(r=>r.profileId).join(', ')+'. Use only supplied candidate IDs: '+[...ids].join(', ')+'. With one candidate, rejectedReasons must be empty.');
 return {ranked,recommendedProfileId:ranked[0]?.profileId||'',modelRecommendedProfileId:value.recommendedProfileId,rejectedReasons:value.rejectedReasons.filter(r=>r.profileId!==ranked[0]?.profileId)};
}
function obligations(p,catalog,componentIds){
 const out=[];
 for(const part of p.components){const entry=catalog.entries.find(e=>e.id===part.patternId),scope=part.scope==='system'?componentIds:part.componentIds;
  if(part.scope==='components'&&entry.dimension==='system_style'&&scope.length===componentIds.length)
   throw Error('A supporting style must target a proper subset of the topology');
  if(!scope.length||scope.some(id=>!componentIds.includes(id)))throw Error('Pattern scope references an unknown topology component');
  for(const o of entry.obligations)out.push({obligationId:entry.id+'.'+o.id,patternId:entry.id,componentIds:scope,requirementIds:scope.map((_,i)=>'PAT-'+hash({pattern:entry.id,obligation:o.id,component:scope[i]}).slice(0,16)),target:o.target,text:o.text,verification:o.verification});
 }
 return out;
}
function validateBinding(m){
 const b=m.patternBinding;if(!b)return m;validate(binding,b);
 if(!Number.isInteger(b.adrNumber)||m.decisions.filter(d=>d.id===b.decisionId&&d.title==='Architecture pattern').length!==1||m.decisions.filter(d=>d.title==='Architecture pattern').length!==1||!b.obligations.length)throw Error('Invalid architecture pattern binding');
 const seen=new Set();for(const o of b.obligations){if(seen.has(o.obligationId)||!o.componentIds.length||o.componentIds.length!==o.requirementIds.length||!m[o.target].includes(o.text))throw Error('Missing or duplicate pattern obligation mapping');seen.add(o.obligationId);
  o.requirementIds.forEach((id,i)=>{const r=m.foundationRequirements.find(r=>r.id===id);if(!r||!r.mandatory||r.discovery==='not_applicable'||r.componentId!==o.componentIds[i]||r.text!==o.text||!m.components.some(c=>c.id===r.componentId))throw Error('Missing pattern obligation Foundation requirement');
   if(r.discovery!=='not_applicable'&&!m.acceptanceCriteria.some(c=>c.requirementId===id&&c.required&&['command','service'].includes(c.type)))throw Error('Pattern obligation requires a behavioral command or service check: '+id);});
 }
 return m;
}
function validatePlan(plan,m){
 if(!m.patternBinding)return;
 for(const o of m.patternBinding.obligations)for(const id of o.requirementIds){const requirement=m.foundationRequirements.find(r=>r.id===id);
  if(!['present_verified','not_applicable'].includes(requirement.discovery)&&!plan.foundation.some(i=>i.requirementIds.includes(id)&&i.decisionIds.includes(m.patternBinding.decisionId)))throw Error('Foundation plan lacks approved pattern obligation coverage: '+id);
 }
 for(const item of [...plan.foundation,...plan.features])if(item.componentIds.some(id=>m.patternBinding.obligations.some(o=>o.componentIds.includes(id)))&&!item.decisionIds.includes(m.patternBinding.decisionId))throw Error('Plan item lacks binding architecture decision');
}
function validatePackage(c,requirements){
 const m=c.artifacts.find(a=>a.logical_id==='stack-manifest')?.content;if(!m?.patternBinding){if(c.artifacts.some(a=>a.logical_id==='architecture-pattern-recommendation'))throw Error('Architecture pattern binding is missing');return;}
 const snapshot=c.artifacts.find(a=>a.logical_id==='architecture-pattern-inputs')?.content,recommendation=c.artifacts.find(a=>a.logical_id==='architecture-pattern-recommendation')?.content;
 if(!snapshot||!recommendation||hash(recommendation)!==m.patternBinding.recommendationHash||snapshot.catalogHash!==hash(snapshot.catalog)||snapshot.scoringHash!==hash(snapshot.scoring)||m.patternBinding.catalogHash!==snapshot.catalogHash||m.patternBinding.scoringHash!==snapshot.scoringHash||m.patternBinding.requirementsRevision!==snapshot.requirementsRevision||recommendation.selectedProfileId!==m.patternBinding.selectedProfileId)throw Error('Architecture pattern package identity mismatch');
 if(!requirements||requirements.id!==snapshot.requirementsArtifactId||requirements.content_hash!==snapshot.requirementsRevision)throw Error('Architecture requirements pin mismatch');
 validateCatalog(snapshot.catalog,snapshot.scoring);validateConstraints(snapshot.constraints,requirements.content,snapshot.catalog);
 if(hash(snapshot.constraints)!==hash(requirements.content.architectureConstraints||[]))throw Error('Eligibility constraints differ from approved requirements');
 for(const r of recommendation.ranked)if(!eligibility(r.profile,snapshot.constraints,snapshot.catalog,requirements.content).eligible)throw Error('Ranked profile is ineligible');
 for(const {profile} of recommendation.ranked){
  const review=scopeReview(profile,snapshot.catalog,requirements.content);
  if(review&&!review.eligible(recommendation.scopeReviews?.find(r=>r.profileId===profile.profileId)?.evidence))throw Error('Insufficient architecture scope evidence');
 }
 const recalculated=rank({profiles:recommendation.ranked.map(({profileId,scores,rationale,risks,uncertainties})=>({profileId,scores,rationale,risks,uncertainties})),recommendedProfileId:recommendation.modelRecommendedProfileId,rejectedReasons:recommendation.rejectedReasons},recommendation.ranked.map(r=>r.profile),snapshot,requirements.content);
 if(hash(recalculated.ranked)!==hash(recommendation.ranked)||recalculated.recommendedProfileId!==recommendation.recommendedProfileId)throw Error('Architecture ranking must be calculated by code');
 const selected=recommendation.ranked.find(r=>r.profileId===recommendation.selectedProfileId);if(!selected||!eligibility(selected.profile,snapshot.constraints,snapshot.catalog,requirements.content).eligible)throw Error('Selected architecture profile is ineligible');
 if(recommendation.selectedProfileId!==recommendation.recommendedProfileId&&!recommendation.override?.reason?.trim())throw Error('Architecture profile override requires a reason');
 validateBinding(m);
 const scope=topologyReview(selected.profile,snapshot.catalog,m.components);
 if(scope)scope.verify(c.artifacts.find(a=>a.logical_id==='architecture-scope-review')?.content);
 const choice=m.decisions.find(d=>d.id===m.patternBinding.decisionId).choice;
 if(hash(JSON.parse(choice))!==hash(selected.profile))throw Error('Architecture decision differs from selected profile');
 const expected=obligations(selected.profile,snapshot.catalog,m.components.map(c=>c.id));if(hash(expected)!==hash(m.patternBinding.obligations))throw Error('Approved pattern obligations differ from pinned catalog');
}
async function fresh(db,projectId,attemptId){
 const rows=(await db.query("SELECT a.status,b.content FROM pm_planning.bootstrap_attempts a JOIN pm_planning.bootstrap_artifacts b ON b.attempt_id=a.id WHERE a.id=$1 AND b.logical_id='architecture-pattern-inputs' ORDER BY b.version DESC LIMIT 1",[attemptId])).rows;
 if(!rows.length||rows[0].status==='approved')return;
 const current=load(),pinned=rows[0].content;if(current.catalogHash!==pinned.catalogHash||current.scoringHash!==pinned.scoringHash)throw Error('STALE: architecture catalog or scoring configuration changed; request a new revision');
}
async function allocateAdr(pool,projectId,decisionId,existingTitles=[]){
 const db=await pool.connect();try{return await transaction(db,async()=>{
  const p=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId])).rows[0];
  p.content.bootstrap??={};const allocations=p.content.bootstrap.adrAllocations??={};if(allocations[decisionId])return allocations[decisionId];
  const used=new Set(Object.values(allocations));
  for(const title of [...existingTitles,...Object.keys(p.content.bootstrap.approvedSources||{})]){const match=/\bADR[- ]+(\d+)\b/i.exec(title);if(match)used.add(Number(match[1]));}
  let number=used.size?Math.max(...used)+1:1;allocations[decisionId]=number;
  await require('../journey.cjs').save(db,p,'system','Reserved architecture ADR number',{decisionId,adrNumber:number});return number;
 });}finally{db.release();}
}

async function generate(pool,project,attempt,requirements,discovery,infer,ask){
 const state=require('./state.cjs'),current=await state.candidate(pool,project.id,attempt.id);
 const changed=attempt.feedback?.decision==='reject'&&attempt.feedback.scope!=='documentation'&&attempt.progress?.feedbackApplied!==hash(attempt.feedback);
 let inputs=current.artifacts.find(a=>a.logical_id==='architecture-pattern-inputs');
 if(!inputs||changed){
  const snapshot=load(),constraints=requirements.content.architectureConstraints;
  // Legacy requirements without raw constraints can be used without inventing facts.
  // Legacy mandatory prose constraints must be revised and approved in Requirements.
  if(!constraints&&requirements.content.constraints.length)throw Error('Revise and approve requirements with structured architectureConstraints before pattern selection');
  validateConstraints(constraints||[],requirements.content,snapshot.catalog);
  inputs=await state.artifact(pool,project.id,attempt.id,'architecture-pattern-inputs',{...snapshot,requirementsArtifactId:requirements.id,requirementsRevision:requirements.content_hash,constraints:constraints||[],requirementEvidence:requirements.content.requirements},[requirements.id,discovery.id]);
 }
 const snapshot=inputs.content;
 let recommendation=current.artifacts.find(a=>a.logical_id==='architecture-pattern-recommendation');
 if(recommendation&&!changed)return {inputs,recommendation};
 const override=attempt.feedback?.patternOverride;
 if(override){
  const alreadyApplied=recommendation?.content.selectedProfileId===override.profileId&&recommendation?.content.override?.reason===override.reason&&recommendation?.content.override?.actor===override.actor;
  if(!recommendation||!alreadyApplied&&override.recommendationHash!==hash(recommendation.content)||!override.reason?.trim())throw Error('Stale architecture profile override');
  const selected=recommendation.content.ranked.find(r=>r.profileId===override.profileId);
  if(!selected||!eligibility(selected.profile,snapshot.constraints,snapshot.catalog,requirements.content).eligible)throw Error('Override profile is ineligible');
  const content={...recommendation.content,selectedProfileId:override.profileId,override:{profileId:override.profileId,reason:override.reason,actor:override.actor}};
  recommendation=await state.artifact(pool,project.id,attempt.id,'architecture-pattern-recommendation',content,[inputs.id]);
  return {inputs,recommendation};
 }
 // The model selects exactly one style. Stored profiles keep the canonical components array.
 const {components,...fields}=profile.properties;
 const approvedIds=requirements.content.requirements.map(r=>r.id);
 fields.justificationRequirementIds=approvedIds.length?list(choice(approvedIds)):{...strings,maxItems:0};
 const styles=snapshot.catalog.entries.filter(e=>e.dimension==='system_style').map(e=>e.id);
 const supporting=snapshot.catalog.entries.filter(e=>e.dimension!=='system_style'||e.scopeOptions.includes('components'));
 const alternatives=['system','components'].flatMap(scope=>{
  const ids=supporting.filter(e=>e.scopeOptions.includes(scope)&&(scope!=='system'||e.dimension!=='system_style')).map(e=>e.id);
  if(!ids.length)return [];
  return [object({patternId:choice(ids),scope:choice([scope]),componentIds:scope==='system'?{...strings,maxItems:0}:{...strings,minItems:1,uniqueItems:true,items:{type:'string',pattern:'^[A-Za-z][A-Za-z0-9_.-]{0,119}$'}}})];
 });
 const proposed=object({...fields,primaryStyle:choice(styles),supportingPatterns:alternatives.length?list({oneOf:alternatives}):{...list(component),maxItems:0}});
 const variants=[
  object({...proposed.properties,deployment:choice(['local']),serverless:{type:'boolean',enum:[false]}}),
  object({...proposed.properties,deployment:choice(['cloud','hybrid'])})
 ];
 const proposalSchema=object({profiles:{type:'array',minItems:1,maxItems:3,items:{oneOf:variants}}});
 // The local validator skips oneOf. Validate the common shape before validateProfile checks compatibility.
 const commonSchema=object({profiles:{...proposalSchema.properties.profiles,items:proposed}});
 function decodeProposal(value){
  validate(commonSchema,value);
  return checkProposal({profiles:value.profiles.map(({primaryStyle,supportingPatterns,...rest})=>{
   for(const item of supportingPatterns){
    validate(component,item);
    if(!supporting.some(e=>e.id===item.patternId&&(item.scope==='components'||e.dimension!=='system_style')))throw Error('Choose a supporting pattern only. Put a different system style in a separate profile.');
   }
   return {...rest,components:[{patternId:primaryStyle,scope:'system',componentIds:[]},...supportingPatterns]};
  })});
 }
 const checkProposal=value=>{validate(schemas.proposal,value);value={...value,profiles:value.profiles.map(p=>profileStatuses(p,snapshot.catalog))};if(value.profiles.length>3)throw Error('At most three profiles');const ids=new Set();for(const p of value.profiles){if(ids.has(p.profileId))throw Error('Duplicate profile ID');ids.add(p.profileId);validateProfile(p,snapshot.catalog);}return value;
 };
 let proposal;
 const savedEligibility=!changed&&current.artifacts.find(a=>a.logical_id==='architecture-pattern-eligibility'&&a.content.eligible?.length);
 if(savedEligibility){
  const refs=(await pool.query('SELECT depends_on FROM pm_planning.bootstrap_dependencies WHERE artifact_id=$1 ORDER BY depends_on',[savedEligibility.id])).rows.map(r=>r.depends_on);
  if(hash(refs)===hash([inputs.id]))try{proposal=checkProposal({profiles:savedEligibility.content.profiles});}catch{/* Invalid checkpoints remain historical; regenerate only the proposal. */}
 }
 if(!proposal)proposal=await infer(project,'Propose up to three distinct compatible architecture profiles for this greenfield project. Prefer modular-monolith for applications unless explicit requirements justify extra complexity. A pipeline, plugin or other style may be simpler for non-application work. Choose exactly one system_style in primaryStyle. Put alternative styles in separate profiles. Evaluate EVERY user journey and operational responsibility. Include a general-purpose candidate for mixed workloads. supportingPatterns may include code_structure, integration_data, or a secondary system_style ONLY with components scope where the catalog allows it. For a specialized workflow inside a broader product, use the general style plus a scoped pattern. A dual-scope style as primary requires justificationRequirementIds covering every approved requirement. Never cite unrelated requirements to qualify. Use [] if none apply. System scope MUST have componentIds:[]; components scope MUST name at least one stable component ID. For local deployment set serverless to false. Only cloud or hybrid deployment can use serverless. Honor the supplied hard constraints. Supply justificationRequirementIds referencing explicit approved requirements for any pattern marked requiresJustification or any serverless deployment; empty evidence excludes complex profiles. Do not invent team size, scale, deployment restrictions or compliance facts.',
  proposalInput(requirements.content,snapshot,attempt.feedback||null),proposalSchema,decodeProposal,ask);
 const eligible=[],excluded=[],scopeReviews=[];
 for(const p of proposal.profiles){
  const result=eligibility(p,snapshot.constraints,snapshot.catalog,requirements.content);
  const review=scopeReview(p,snapshot.catalog,requirements.content);
  if(result.eligible&&review){
   const evidence=await infer(project,'Independently review each dual-scope system style against every approved requirement exactly once. Does the requirement itself need this pattern? Consuming its output or controlling a subsystem does not count. Use fits=false when uncertain or unrelated. Explain the decision for each requirement.',
    {profile:p,requirements:designRequirements(requirements.content),styles:snapshot.catalog.entries.filter(e=>p.components.some(c=>c.patternId===e.id)&&e.dimension==='system_style'&&e.scopeOptions.includes('components'))},review.schema,review.check,ask);
   scopeReviews.push({profileId:p.profileId,evidence});
   if(!review.eligible(evidence)){result.eligible=false;result.failures.push('scope-review-failed');}
  }
  if(result.eligible)eligible.push(p);else excluded.push({profile:p,...result});
 }
 await state.artifact(pool,project.id,attempt.id,'architecture-pattern-eligibility',{profiles:proposal.profiles,excluded,eligible,scopeReviews},[inputs.id]);
 if(!eligible.length)throw Error('No eligible architecture profiles; inspect architecture-pattern-eligibility and clarify approved requirements');
 const scoringSchema=assessmentSchema(eligible,requirements.content);
 const judged=await infer(project,'Assess every supplied eligible architecture profile against the fixed scoring anchors. Evaluate whole-product fit across every approved requirement and each pattern scope. Penalize unrelated obligations and partial solutions. Explain why the primary style fits the complete product and each supporting pattern fits only its named components. Higher is better. Scores must be integers 0-4. For each known score cite at least one exact requirements.requirements[].id. Never cite a profile, constraint or scoring anchor as evidence. Missing evidence stays known:false,value:0,requirementIds:[] and is surfaced as uncertainty. Do not invent team size or scale. Use only exact profileId values supplied in profiles for all references, including rejectedReasons. Never use pattern names or invent alternative IDs. When only one eligible profile is supplied, rejectedReasons MUST be []. Return rationale, risks and uncertainties; totals and ranking are calculated by code.',
  {requirements:designRequirements(requirements.content),profiles:eligible,scoring:snapshot.scoring},scoringSchema,value=>{validate(scoringSchema,value);rank(value,eligible,snapshot,requirements.content);return value;},ask);
 const ranked=rank(judged,eligible,snapshot,requirements.content);
 // Ensure every alternative has a reviewable rejection reason even if omitted by the model.
 for(const item of ranked.ranked.slice(1))if(!ranked.rejectedReasons.some(r=>r.profileId===item.profileId))ranked.rejectedReasons.push({profileId:item.profileId,reason:'Lower deterministic rank; review criterion scores, evidence and uncertainties.'});
 recommendation=await state.artifact(pool,project.id,attempt.id,'architecture-pattern-recommendation',{...ranked,selectedProfileId:ranked.recommendedProfileId,override:null,excluded,scopeReviews},[inputs.id]);
 return {inputs,recommendation};
}

const schemas={profile,constraint,assessment,binding,proposal:object({profiles:list(profile)})};
module.exports={topologyReview,scopeReview,generate,schemas,assessmentSchema,load,designRequirements,proposalInput,profileStatuses,constraintCatalog,validateCatalog,validateConstraints,validateProfile,eligibility,rank,obligations,validateBinding,validatePlan,validatePackage,fresh,allocateAdr};

'use strict';
const contracts=require('./contracts.cjs'),architecture=require('./architecture.cjs'),state=require('./state.cjs'),patterns=require('./patterns.cjs');
const {hash}=require('../planning-modes.cjs');
const grounding=require('./constraint-grounding.cjs');
const object=properties=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
async function generate(pool,project,attempt,run,discovery,input,patternProject,ask){
 const requirements=structuredClone(contracts.schemas.requirements);
 requirements.properties.requirements.items.properties.id={type:'string',pattern:'^REQ-[0-9]{3}$',minLength:7,maxLength:7};
 delete requirements.properties.clarifications;
 delete requirements.properties.architectureConstraints;
 requirements.required=requirements.required.filter(k=>k!=='architectureConstraints');
 const question=structuredClone(contracts.schemas.question);
 question.properties.kind.enum=['fact'];
 question.properties.alternatives.maxItems=0;
 question.properties.recommended.enum=[''];
 const schema=object({requirements,questions:{type:'array',maxItems:15,items:question}});
 const draftKey='requirements-draft-'+hash({version:2,discovery:discovery.id,feedback:attempt.feedback||null,answers:input.confirmedAnswers||[]});
 const cached=(await state.candidate(pool,project.id,attempt.id)).artifacts.find(a=>a.logical_id===draftKey);
 let draft=cached?.content||await architecture.infer(project,'Produce project requirements grounded in the supplied documentation and observed evidence. Assign distinct sequential IDs REQ-001, REQ-002. Preserve every material documented requirement. Business functions belong in requirements; constraints contain only explicit mandatory architecture or deployment restrictions. Do not design architecture or generate structured architecture rules yet. Architecture decisions are reviewed in the next stage. Ask only indispensable missing PROJECT facts, such as a conflicting required deployment destination. Public technical facts (language behavior, WCAG standards), framework choices, implementation techniques and optional preferences MUST NOT block this stage; keep these in uncertainties for architecture research/review. Otherwise questions:[]. Every question MUST have kind:"fact", alternatives:[] and recommended:"". Never repeat confirmed questions or ask the user to re-enter documented facts.',
  {intake:run.intake,discovery:require('./discovery.cjs').bounded(discovery.content),confirmedAnswers:input.confirmedAnswers||[],reviewFeedback:attempt.feedback||null},schema,value=>{
   contracts.validate(schema,value);contracts.unique(value.requirements.requirements);
   for(const q of value.questions){contracts.validateQuestion(q);if((input.confirmedAnswers||[]).some(a=>a.question?.trim().toLowerCase()===q.question.trim().toLowerCase()))throw Error('Invalid repeated confirmed question');}
   return value;
  },ask,'writer');
 if(!cached&&draft.questions.length){
  const selection=object({blockingIndexes:{type:'array',maxItems:draft.questions.length,items:{type:'number',enum:draft.questions.map((_,i)=>i)}}});
  const reviewed=await architecture.infer(project,'Review proposed blockers. Retain ONLY indispensable missing private PROJECT facts that prevent requirements preparation. Public technical knowledge (JavaScript number behavior, accessibility contrast standards), framework/architecture choices and implementation techniques are NOT user blockers. Already documented facts are NOT blockers. Return blockingIndexes:[] if none qualify. Do not answer questions or invent project facts.',{questions:draft.questions,documentation:discovery.content.documentation},selection,undefined,ask,'writer');
  const retained=new Set(reviewed.blockingIndexes),deferred=draft.questions.filter((_,i)=>!retained.has(i));
  draft={...draft,requirements:{...draft.requirements,uncertainties:[...draft.requirements.uncertainties,...deferred.map(q=>'Architecture research/review: '+q.question)]},questions:draft.questions.filter((_,i)=>retained.has(i))};
 }
 if(!cached)await state.artifact(pool,project.id,attempt.id,draftKey,draft,[discovery.id]);
 if(draft.questions.length||!patternProject)return draft;
 const ids=draft.requirements.requirements.map(r=>r.id),constraints=draft.requirements.constraints;
 if(!constraints.length)return {...draft,requirements:{...draft.requirements,architectureConstraints:[]}};
 const rules=[];
 for(const [index,text] of constraints.entries()){
  const rule=structuredClone(patterns.schemas.constraint);
  rule.properties.id={type:'string',const:'CON-'+String(index+1).padStart(3,'0')};
  rule.properties.requirementIds.items={type:'string',enum:ids};
  rule.properties.sourceConstraintIndexes={type:'array',minItems:1,maxItems:1,items:{type:'number',enum:[index]}};
  const catalog=patterns.load().catalog,targets=grounding.targets(text,catalog);
  const variants=rule.properties.kind.enum.flatMap(kind=>{
   if(kind==='review_required'&&!targets.reviewRequired)return [];
   if(kind==='forbid_serverless'&&!targets.serverless)return [];
   const variant=JSON.parse(JSON.stringify(rule));variant.properties.kind.enum=[kind];
   const values=kind==='forbid_serverless'?['serverless']:targets[kind.split('_').pop()];
   if(values&&!values.length)return [];
   if(values)variant.properties.value.enum=values;
   if(kind==='implementation_requirement'){variant.properties.known.const=true;variant.properties.value.const=text;}
   if(kind==='review_required')variant.properties.known.const=false;
   return [variant];
  });
  const key='constraint-rule-'+hash({version:3,draft:draftKey,index,text});
  const prior=(await state.candidate(pool,project.id,attempt.id)).artifacts.find(a=>a.logical_id===key);
  const result=prior?.content||(variants.length===1?grounding.implementation(rule.properties.id.const,index,text):await architecture.infer(project,'Classify this ONE source constraint. Return one architecture rule. Use the exact supplied constraint index and ID. Use only supplied requirement IDs. Pattern/capability values must match the catalog. Deployment values: local/cloud/hybrid. forbid_serverless value: serverless. Product behavior, UI/accessibility, technology implementation details and optional/deferred design choices use implementation_requirement, known:true, value containing the original constraint; these remain mandatory design inputs but do not restrict pattern eligibility. Explicit mandatory architecture restrictions that cannot be represented use review_required, known:false. Never treat a product/UI requirement as an unknown architecture restriction. Restrict patterns ONLY when the source constraint itself explicitly states that restriction. Do not derive deployment from numeric precision, branding, visual design, arithmetic, accessibility or other product details. No infinite precision is an implementation requirement and never requires independent deployment or microservices. Do not borrow an unrelated requirement to justify a restriction.',
   {constraint:{index,id:rule.properties.id.const,text},requirements:draft.requirements.requirements,patternCatalog:patterns.constraintCatalog()}, {oneOf:variants},value=>{
    const variant=variants.find(v=>v.properties.kind.enum.includes(value?.kind));
    if(!variant)throw Error('Unknown architecture constraint kind');
    contracts.validate(variant,value);
    patterns.validateConstraints([{...value,sourceConstraintIndexes:[0]}],{...draft.requirements,constraints:[text]},patterns.load().catalog);return value;
   },ask,'writer'));
  if(!prior)await state.artifact(pool,project.id,attempt.id,key,result,[discovery.id]);
  rules.push(result);
 }
 patterns.validateConstraints(rules,draft.requirements,patterns.load().catalog);
 return {...draft,requirements:{...draft.requirements,architectureConstraints:rules}};
}
function evidenceFor(content,constraint,feedback){
 return {summary:content.summary,constraint,sources:constraint.sourceConstraintIndexes.map(i=>content.constraints[i]),
  requirements:content.requirements.filter(r=>constraint.requirementIds.includes(r.id)),
  history:(content.clarifications||[]).filter(a=>a.id===constraint.id),feedback};
}
// Only a source obligation can require a named implementation choice.
// Never promote a suggestion in a prior draft to a new prerequisite.
const supplier=/\b(?:providers?|vendors?|suppliers?|hosting facilit(?:y|ies)|data cent(?:er|re)s?)\b/i;
const selection=/\b(?:which|what specific|name|identify|selected|chosen|identified|considered|select|choose)\b/i;
const businessQuestion='What must the design guarantee, and which implementation choices can be made later?';
function asksForSupplier(text,sources){
 return supplier.test(text)&&selection.test(text)&&!sources.some(t=>supplier.test(t)&&/\b(?:name|select|specify|choose|identify|approved|named|specific|mandated|designated|selected|chosen|only)\b/i.test(t));
}
function repeated(question,previous){
 const normalize=t=>String(t||'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
 return previous.some(q=>q&&normalize(q)===normalize(question));
}
function nextQuestion(content,rule){
 const history=(content.clarifications||[]).filter(a=>a.id===rule.id);
 const last=history.at(-1),question=last?.followUp||'';
 const sources=rule.sourceConstraintIndexes.map(i=>content.constraints[i]);
 if(question&&(asksForSupplier(question,sources)||repeated(question,history.map(a=>a.question)))){
  return {question:businessQuestion,resumeAnswer:last.response};
 }
 return {question};
}
// Both operations are read-only. Proposed answers never enter a revision until confirmed.
async function draftAnswer(pool,projectId,body,ask){
 const {project,original,feedback}=await state.clarificationSource(pool,projectId,body);
 const content=original.content,constraint=state.unresolved(content).find(rule=>rule.id===body.constraintId);
 if(!constraint)throw Error('Unknown unresolved constraint');
 const evidence=evidenceFor(content,constraint,feedback);
 const questionOnly=body.questionOnly===true;
 const question=nextQuestion(content,constraint).question||body.question;
 const instruction=questionOnly?
  'Write one focused, plain-language question for the business owner about the missing decision in this mandatory constraint. Ask what outcome or boundary must be guaranteed. Never request a vendor, hosting facility, product or implementation selection unless the source explicitly requires it. Do not include internal IDs, proposed answers or a preamble.':
  'Write a concise plain-text proposed business answer for the owner to edit. Address only the question using the supplied evidence. No headings, markdown, internal IDs, proposed technical designs or lists of further questions. Preserve the entire obligation. Do not select any deployment model, provider or facility unless explicitly required. Never invent business facts or legal obligations. If a mandatory fact is absent, state what is missing. Do not add a list of unrelated decisions. Leave implementation choices open unless the source explicitly requires one.';
 return architecture.infer(project,instruction,{...evidence,question:questionOnly?undefined:question},object({response:{type:'string',minLength:1}}),result=>{
  if(typeof result?.response!=='string'||!result.response.trim())throw Error('A draft is required');
  if(questionOnly&&asksForSupplier(result.response,evidence.sources))return {response:businessQuestion};
  return {response:result.response.trim()};
 },ask);
}
function pendingDecision(response){
 return /\b(?:facts?|decisions?|details?|items?)\s+(?:still\s+)?(?:requiring|awaiting|pending|require)\s+(?:the\s+)?(?:owner\s+)?confirmation\b|\b(?:undecided|to be confirmed|not yet decided)\b/i.test(response);
}
function deploymentEvidence(rule,quote,catalog){
 const mentioned=grounding.targets(quote,catalog).deployment;
 if(mentioned.length!==1||mentioned[0]!==rule.value)return false;
 if(/\b(?:or|either|optional|proposed|example|consider|could|may|might)\b/i.test(quote))return false;
 return /\b(?:must|required|mandatory|only|shall|prohibited|forbidden|never|cannot|no|exclusively)\b/i.test(quote);
}
async function interpretAnswers({project,original,feedback},answers,ask){
 const content=original.content,pending=state.unresolved(content);
 if(!pending.length||!Array.isArray(answers)||answers.length!==pending.length)throw Error('Answer every unresolved question');
 const confirmed=pending.map(rule=>{
  const answer=answers.find(a=>a?.id===rule.id);
  if(!answer||Object.keys(answer).some(k=>!['id','question','response'].includes(k))||
    typeof answer.response!=='string'||!answer.response.trim()||typeof answer.question!=='string'||!answer.question.trim())throw Error('Submit only the question and its answer');
  const followUp=nextQuestion(content,rule).question;
  if(followUp&&answer.question!==followUp)throw Error('Reload the current follow-up question');
  return answer;
 });
 const revised=structuredClone(content),catalog=patterns.load().catalog;
 revised.clarifications??=[];
 for(const answer of confirmed){
  const rule=revised.architectureConstraints.find(r=>r.id===answer.id);
  const evidence=evidenceFor(content,rule,feedback);
  const statements=[...new Set([...evidence.sources,rule.value,...evidence.history.map(a=>a.response),answer.response])];
  const targets=grounding.targets(statements.join(' '),catalog);
  // A list of alternative facilities cannot establish an exclusive deployment.
  // Limit model choices before inference as well as validating citations afterwards.
  const sentences=statements.flatMap(s=>s.split(/[.!?\n]/)).filter(s=>s.trim());
  targets.deployment=targets.deployment.filter(value=>sentences.some(sentence=>{
   const mentioned=grounding.targets(sentence,catalog).deployment;
   return mentioned.includes(value)&&!(mentioned.length>1&&/\b(?:or|either)\b/i.test(sentence)&&
    !/\b(?:neither|forbid|prohibit|cannot|must not|shall not|never|exclude)\b/i.test(sentence));
  }));
  const previousQuestions=evidence.history.flatMap(a=>[a.question,a.followUp]).filter(Boolean);
  const scope=nextQuestion(content,rule);
  // A scoped answer may resolve the business constraint and defer a supplier.
  // Keep the full text in the revision even when it mentions open implementation work.
  const values={implementation_requirement:[''],review_required:['']};
  for(const kind of patterns.schemas.constraint.properties.kind.enum){
   const options=kind==='forbid_serverless'?(targets.serverless?['serverless']:[]):targets[kind.split('_').at(-1)];
   if(Array.isArray(options)&&options.length)values[kind]=options;
  }
  const schema={oneOf:Object.entries(values).map(([kind,targets])=>object({
   kind:{type:'string',const:kind},value:{type:'string',enum:targets},
   followUp:kind==='review_required'?{type:'string',minLength:1}:{type:'string',const:''}
  }))};
  let result=await architecture.infer(project,
   'Map an owner answer to ONE architecture eligibility rule. Only the original obligation and explicit owner mandates define what must be settled. Deferred implementation choices do not make a confirmed business constraint unknown. A named supplier, facility or certification is not a prerequisite unless explicitly demanded by the source. Never expand the scope based on earlier generated questions or proposals. If the owner specifies what the design must guarantee but leaves implementation choices open, retain the business obligation as implementation_requirement unless an explicit catalog restriction applies. Ask only about a genuinely missing mandatory fact. Do not ask for reasons, regulations, vendors, providers, regions or any extra details unless required by the actual source. Classify explicit restrictions before implementation details. Use require_pattern, forbid_pattern, require_capability, forbid_capability, require_deployment, forbid_deployment or forbid_serverless with an allowed target when explicitly required or prohibited. A mandatory deployment together with implementation details is require_deployment. Never infer deployment from jurisdiction or technology. If the decision is clear and no catalog restriction applies choose implementation_requirement. Only if the actual decision is missing, contradictory or cannot be represented faithfully choose review_required and ask one focused business question. Examples: "Cloud hosting is mandatory" maps to require_deployment, cloud. "Store records for five months" maps to implementation_requirement. "We have not decided" maps to review_required. Return empty value for implementation_requirement and review_required. Return empty followUp except for review_required.',
   {sources:evidence.sources,originalObligation:rule.value,earlierAnswers:evidence.history.filter(a=>a.response!==answer.response).map(a=>a.response),feedback,allowedTargets:values,answer},schema,result=>{
    if(!Object.hasOwn(values,result?.kind)||!values[result.kind].includes(result.value)||typeof result.followUp!=='string')throw Error('Unknown constraint target');
    const unresolved=result.kind==='review_required';
    if(unresolved!==!!result.followUp.trim())throw Error('Only unresolved constraints require a follow-up question');
    return result;
   },ask);
  const evidenceChoices=answer.response.split(/[.!?\n]/).map(s=>s.trim()).filter(s=>s&&!pendingDecision(s)&&
   !/\b(?:not (?:yet )?(?:selected|chosen|confirmed|decided|determined)|unsure|unknown|no idea|requires? (?:owner )?(?:input|confirmation))\b/i.test(s));
  if(!evidenceChoices.length&&pendingDecision(answer.response)){
   throw Error('The answer lists an open decision without a confirmed requirement. Add the mandatory condition to this answer. No new revision was created.');
  }
  if(evidenceChoices.length&&result.kind==='review_required'&&(pendingDecision(answer.response)||scope.resumeAnswer||asksForSupplier(result.followUp,evidence.sources)||repeated(result.followUp,previousQuestions))){
   const check=object({outcome:{type:'string',enum:['mandatory_gap','business_obligation','restriction']},evidence:{type:'string',enum:['',...new Set(evidenceChoices)]},followUp:{type:'string'}});
   const assessed=await architecture.infer(project,
    'Check whether the answer already defines the mandatory business outcome. An unselected supplier or facility is a deferred implementation choice unless the source explicitly requires a named selection. Do not make optional decisions prerequisites. If the business outcome is defined and no architecture target is mandated, return business_obligation and quote the exact words in the answer confirming that outcome. Use restriction for an explicit architecture target. Use mandatory_gap only for a conflict or a missing fact necessary to satisfy the original obligation. Ask one new focused business followUp only for a mandatory_gap, otherwise leave followUp empty.',
    {sources:evidence.sources,answer,previousQuestions},check,decision=>{
     if(!check.properties.outcome.enum.includes(decision?.outcome)||typeof decision.followUp!=='string')throw Error('Missing clarification assessment');
     if(decision.outcome==='business_obligation'&&!evidenceChoices.includes(decision.evidence))throw Error('Quote the confirmed obligation from the answer');
     if((decision.outcome==='mandatory_gap')!==!!decision.followUp.trim())throw Error('Only a mandatory gap needs a question');
     return decision;
    },ask);
   if(assessed.outcome==='business_obligation')result={kind:'implementation_requirement'};
   else if(assessed.outcome==='mandatory_gap')result={kind:'review_required',followUp:assessed.followUp};
  }
  // Check for a second obligation hidden behind a clear implementation answer.
  // A mention alone is insufficient. A correction must cite the owner's actual words.
  const restrictions=Object.entries(values).flatMap(([kind,targets])=>targets.filter(Boolean).map(value=>({kind,value})));
  if(restrictions.length&&result.kind!=='review_required'){
   const choices=new Map(restrictions.map(r=>[r.kind+' '+r.value,r]));
   const audit=object({restriction:{type:'string',enum:[...choices.keys(),'none','unclear']},quote:{type:'string'},followUp:{type:'string'}});
   result=await architecture.infer(project,
    'Check every sentence for an explicit architecture mandate, even when it also answers a different question. Select the required or prohibited target if mandatory and quote the exact supporting text. A location is different from a deployment type. Local data centers, localized data, and a choice between cloud or local facilities do not require local deployment. Use none for allowed alternatives, optional or incidental mentions. Quote the full sentence including alternatives. A supplier being undecided does not make deployment ambiguous. Use unclear with one focused business followUp question only for conflicting or unrepresentable mandates. Otherwise followUp must be empty. Never infer deployment from jurisdiction.',
    {statements,restrictions:[...choices.keys()]},audit,decision=>{
     if(typeof decision?.followUp!=='string')throw Error('Missing verification result');
     if(decision.restriction==='unclear'&&decision.followUp.trim())return {kind:'review_required',followUp:decision.followUp};
     if(decision.followUp.trim())throw Error('Only unclear restrictions require a follow-up');
     if(decision.restriction==='none')return result.kind==='implementation_requirement'?result:null;
     const restriction=choices.get(decision.restriction);
     if(!restriction||typeof decision.quote!=='string'||!decision.quote.trim()||!statements.some(t=>t.includes(decision.quote)))throw Error('Cite the exact restriction');
     if(restriction.kind.endsWith('_deployment')){
      const cited=sentences.filter(s=>decision.quote.includes(s.trim())||s.includes(decision.quote));
      if(!cited.some(s=>deploymentEvidence(restriction,s,catalog)))return null;
     }
     if(result.kind!=='implementation_requirement'&&(result.kind!==restriction.kind||result.value!==restriction.value))return null;
     return restriction;
    },ask);
  }
  if(!result)result={kind:'review_required',followUp:'Which conditions are mandatory, and which options are acceptable alternatives?'};
  if(result.kind==='review_required'){
   const followUp=result.followUp.trim();
   if(asksForSupplier(followUp,evidence.sources)||repeated(followUp,[...previousQuestions,answer.question])||
      evidence.history.some(a=>a.response.trim()===answer.response.trim())&&!scope.resumeAnswer){
    throw Error('This answer still leaves a mandatory condition unclear. Edit the existing answer to state what the design must guarantee. No new revision was created.');
   }
   revised.clarifications.push({...answer,followUp});
  }
  else{
   Object.assign(rule,{kind:result.kind,known:true,value:result.kind==='implementation_requirement'?rule.value:result.value});
   revised.clarifications.push(answer);
  }
 }
 patterns.validateConstraints(revised.architectureConstraints,revised,catalog);
 return revised;
}
module.exports={generate,draftAnswer,interpretAnswers,pendingDecision,nextQuestion};

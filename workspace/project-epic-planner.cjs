const {hash}=require('./planning-modes.cjs');
const {scopeText,requirementVariants}=require('./semantic-requirements.cjs');
const {chat}=require('./services.cjs');
const {stageItems,canonicalInput,stageVersions}=require('./epic-planning-checkpoints.cjs');

const contextTokens=131072;
const outputTokens=16384;
const inputBudget=contextTokens-outputTokens-4096;
const text=value=>typeof value==='string'?value.trim():'';
const sortedKeys=values=>[...new Set(values)].sort();
const relations=new Set(['EQUIVALENT','SUBSET','PARTIAL_OVERLAP','COMPLEMENTARY','DEPENDENCY','SHARED_CONTEXT','DISTINCT']);
const scopeBlocking=new Set(['EQUIVALENT','SUBSET','PARTIAL_OVERLAP','NEEDS_REVIEW']);
const promptVersion='epic-topdown-v1';
const candidateKey=keys=>'EPIC-'+hash(sortedKeys(keys));
const trackerKey=row=>'TRACKER-'+String(row.tracker_project_id)+'-'+String(row.tracker_wp_id);
const normalizedScope=epic=>[sortedKeys(epic.requirementKeys),
  ...['outcome','inScope','outOfScope','domain'].map(field=>scopeText(epic[field]??''))];
const split=(items,size)=>Array.from({length:Math.ceil(items.length/size)},(_,i)=>items.slice(i*size,(i+1)*size));

function decisionIdentity(a,b,requirements){
  const [left,right]=[a,b].sort((x,y)=>x.key<y.key?-1:1);
  return {leftKey:left.key,rightKey:right.key,
    scopeHash:hash([normalizedScope(left),normalizedScope(right)])};
}

async function invoke(system,input,infer=chat,schema,checkpointRequirementIds){
  const content=JSON.stringify(input);
  const inputTokens=require('./profile-capacity.cjs').estimate({system,prompt:content,format:schema});
  if(inputTokens>inputBudget){
    throw Object.assign(Error('Planning input exceeds its context budget.'),{code:'PLANNING_CONTEXT'});
  }
  const availableOutput=contextTokens-4096-inputTokens;
  let output=outputTokens;
  for(;;){
    try{
      return await require('./model-retry.cjs').withRecovery(output<availableOutput?['MODEL_OUTPUT_LIMIT']:[],()=>infer(system,[{role:'user',content}],true,{role:'backlog',requireComplete:true,
        context:contextTokens,output,schema,...(checkpointRequirementIds?{checkpointRequirementIds}:{})}));
    }catch(error){
      if(error.code!=='MODEL_OUTPUT_LIMIT'){
        if(require('./inference-orchestrator.cjs').canSplit(error))error.code='PLANNING_CONTEXT';
        throw error;
      }
      if(output>=availableOutput){
        // Existing callers split or summarize requests when their response cannot fit.
        error.code='INVALID_MODEL_JSON';
        throw error;
      }
      output=Math.min(output*2,availableOutput);
    }
  }
}

const stringSchema={type:'string'};
const outcomeFields={title:stringSchema,domain:stringSchema,outcome:stringSchema,inScope:stringSchema,
  outOfScope:stringSchema,creationReason:stringSchema};
const outcomeSchema={type:'object',additionalProperties:false,required:Object.keys(outcomeFields),properties:outcomeFields};
const blueprintSchema={type:'object',required:['epics'],properties:{epics:{type:'array',items:outcomeSchema}}};
const summarySchema={type:'object',required:['summary'],properties:{summary:stringSchema}};
function placementSchema(batch,blueprint){
  const assignment={type:'object',additionalProperties:false,required:['epic','reason'],properties:{
    epic:{type:'string',enum:[...blueprint.map(group=>group.id),'UNMAPPED']},reason:stringSchema,
  }};
  return {type:'object',additionalProperties:false,required:['ownership'],properties:{
    ownership:{type:'object',additionalProperties:false,required:batch.map(row=>row.key),
      properties:Object.fromEntries(batch.map(row=>[row.key,assignment]))},
  }};
}
function pairSchema(pairs){
  const properties=Object.fromEntries(pairs.map(({id,left,right})=>[id,{
    type:'object',additionalProperties:false,required:['relationship','subsetKey','reason'],
    properties:{relationship:{type:'string',enum:[...relations]},subsetKey:{type:'string',enum:[left,right,'NONE']},broader:outcomeSchema,
      reason:{type:'string',minLength:1}},
  }]));
  return {type:'object',additionalProperties:false,required:['relationships'],properties:{
    relationships:{type:'object',additionalProperties:false,required:Object.keys(properties),properties},
  }};
}

const blueprintPrompt='Design the project Epic hierarchy top down from the approved product context and delivery needs. '+
  'First determine the broad deliverable outcomes a product owner could independently accept. Each Epic states a concrete completion condition, '+
  'descriptive domain, included responsibilities, explicit exclusions, and why its boundary is justified. '+
  'Group complementary capabilities into the same broad outcome when they contribute to that completion condition. '+
  'Individual features, integrations, vendors, interfaces, technical components, document topics and implementation steps ordinarily belong within these scopes. '+
  'Use the smallest coherent set supported by the needs, without a numeric target. Preserve independently deliverable outcomes. '+
  'Use existing Epic scopes as reuse candidates and preserve their existing identities. Return only epics with title, domain, outcome, inScope, outOfScope and creationReason.';

const briefPrompt='Summarize the broad product and technical delivery needs from this evidence for a later project-wide architecture pass. '+
  'Preserve distinct outcomes, critical constraints, and complementary needs. Do not propose Epics, ownership, identities, stories or tasks.';

const placementPrompt='Evaluate each canonical requirement independently against the fixed whole-project Epic blueprint. '+
  'Read the full text, source statements, intent, domain, included scope, exclusions, and dependencies. '+
  'Choose the single Epic responsible for implementing the requirement. A shared term, actor, domain or prerequisite is insufficient for ownership. '+
  'Use UNMAPPED when every scope is unsuitable or materially ambiguous. Explain each decision using the actual requirement and scope evidence. '+
  'For UNMAPPED explain the missing outcome or incompatible constraints. Return ownership keyed by every supplied local requirement ID.';

function normalizeBlueprint(answer){
  if(!Array.isArray(answer?.epics)||!answer.epics.length)throw Error('Invalid project Epic blueprint.');
  const seen=new Set();
  return answer.epics.map((row,index)=>{
    if(Object.keys(outcomeFields).some(field=>!text(row?.[field]))||row.title.length>180)
      throw Error('A blueprint Epic needs a title, descriptive domain, outcome, boundaries and rationale.');
    const title=scopeText(row.title);
    if(seen.has(title))throw Error('Duplicate blueprint Epic title.');
    seen.add(title);
    return {id:'E'+(index+1),...Object.fromEntries(Object.keys(outcomeFields).map(field=>[field,text(row[field])]))};
  });
}

function normalizePlacement(answer,batch,blueprint){
  const keys=new Set(batch.map(row=>row.key));
  const ownership=answer?.ownership;
  if(!ownership||typeof ownership!=='object'||Array.isArray(ownership)||
    Object.keys(ownership).length!==keys.size||Object.keys(ownership).some(key=>!keys.has(key)))
    throw Error('Planning response omitted or added requirement identities.');
  const valid=new Set(blueprint.map(row=>row.id));
  return batch.map(row=>{
    const assignment=ownership[row.key];
    if(!assignment||!text(assignment.reason)||(!valid.has(assignment.epic)&&assignment.epic!=='UNMAPPED'))
      throw Error('Planning batch has an unknown owner or lacks an evidence-based reason.');
    return {key:row.originalKey,epic:assignment.epic,reason:text(assignment.reason)};
  });
}

const retryableOutput=error=>['PLANNING_CONTEXT','INVALID_MODEL_JSON'].includes(error.code)||
  /Planning (?:batch|response)|project Epic blueprint|blueprint Epic|Duplicate blueprint|Ollama .*HTTP 500/.test(error.message);
async function planDrafts(requirements,registry,project,infer,progress,savedPlan,fullReplan=false){
  if(!requirements.length)return {epics:[],unmapped:[],placements:[],blueprint:[]};
  const byInput=requirements.map(row=>({key:row.key,text:row.text,
    evidence:(row.evidence??[]).map(ref=>({sourceId:ref.sourceId,section:ref.section,
      text:ref.text===row.text?undefined:ref.text,excerpt:ref.excerpt===ref.text?undefined:ref.excerpt}))}));
  const projectBrief={...project,topics:undefined};
  // Explanatory finding text and generated summaries must not identify planning work.
  const identityProject={...projectBrief,issueFeedback:project.issueFeedback?.map(({findingId,feedback})=>({findingId,feedback}))};
  // Resolution notes are shared by every planning batch. Reduce them separately
  // so splitting requirements can actually bring each request within budget.
  for(const field of ['issueFeedback','provisionalAssumptions']){
    const notes=projectBrief[field];
    if(!Array.isArray(notes)||!notes.length)continue;
    const prompt='Summarize these Epic planning resolution notes. Preserve reviewer decisions, constraints, and provisional assumptions. Keep the summary concise and distinguish reviewer direction from assumptions.';
    async function summarizeNotes(items){
      try{
        const answer=await invoke(prompt,{notes:items},infer,summarySchema);
        if(!text(answer?.summary))throw Error('Missing planning resolution summary.');
        return answer.summary.trim();
      }catch(error){
        if(!retryableOutput(error)||items.length<2)throw error;
        const middle=Math.ceil(items.length/2);
        const summaries=[await summarizeNotes(items.slice(0,middle)),await summarizeNotes(items.slice(middle))];
        return summarizeNotes(summaries);
      }
    }
    projectBrief[field]=await summarizeNotes(notes);
  }
  const existingEpics=registry.map(({key,title,outcome})=>({key,title,outcome}));
  async function summarize(values){
    try{
      const answer=await invoke(briefPrompt,{project:projectBrief,deliveryEvidence:values},infer,summarySchema);
      if(!text(answer?.summary))throw Object.assign(Error('Missing delivery summary.'),{code:'INVALID_MODEL_JSON'});
      return [answer.summary.trim()];
    }catch(error){
      if(values.length<2||!retryableOutput(error))throw error;
      const mid=Math.ceil(values.length/2);
      return [...await summarize(values.slice(0,mid)),...await summarize(values.slice(mid))];
    }
  }
  async function design(){
    const seed=byInput.map(({text,evidence})=>({text,topics:sortedKeys(evidence.map(ref=>ref.section??ref.sourceId).filter(Boolean))}));
    try{return normalizeBlueprint(await invoke(blueprintPrompt,{project:projectBrief,existingEpics,deliveryEvidence:seed},infer,blueprintSchema));}
    catch(error){
      if(!retryableOutput(error))throw error;
      const mid=Math.ceil(seed.length/2);
      let summaries=seed.length>1?[...await summarize(seed.slice(0,mid)),...await summarize(seed.slice(mid))]:await summarize(seed);
      for(;;){
        try{return normalizeBlueprint(await invoke(blueprintPrompt,{project:projectBrief,existingEpics,deliverySummaries:summaries},infer,blueprintSchema));}
        catch(failure){
          if(!retryableOutput(failure)||summaries.length<2)throw failure;
          const reduced=[];
          for(const pair of split(summaries,2))reduced.push(...await summarize(pair));
          if(reduced.length>=summaries.length)throw failure;
          summaries=reduced;
        }
      }
    }
  }
  const identityEpics=registry.map(({key,outcome,inScope,outOfScope,requirementKeys})=>({key,outcome,inScope,outOfScope,requirementKeys}));
  const blueprintContext=hash(canonicalInput([identityProject,identityEpics,infer.model??null,(infer.versions??stageVersions).blueprint]));
  const blueprintInputs={project:identityProject,existingEpics:identityEpics,requirements:byInput};
  let blueprint=!fullReplan&&savedPlan?.planning?.blueprintContext===blueprintContext&&savedPlan.blueprint?.length?
    savedPlan.blueprint:infer.stage?await infer.stage('blueprint',blueprintInputs,design):await design();
  let placed=0;
  async function place(batch,track=false){
    const local=batch.map((row,index)=>({...row,originalKey:row.key,key:'R'+(index+1)}));
    try{
      const answer=await invoke(placementPrompt,{project:projectBrief,blueprint,
        requirements:local.map(({originalKey,...row})=>row)},infer,placementSchema(local,blueprint),batch.map(row=>row.key));
      const normalized=normalizePlacement(answer,local,blueprint);
      if(track){
        placed+=batch.length;
        progress('Drafting Epics',{completed:placed,total:byInput.length,unit:'requirements reviewed'});
      }
      return normalized;
    }catch(error){
      if(!retryableOutput(error))throw error;
      if(batch.length===1){
        if(track){
          placed++;
          progress('Drafting Epics',{completed:placed,total:byInput.length,unit:'requirements reviewed'});
        }
        return [{key:batch[0].key,epic:'UNMAPPED',reason:error.message,needsReview:true}];
      }
      const mid=Math.ceil(batch.length/2);
      return [...await place(batch.slice(0,mid),track),...await place(batch.slice(mid),track)];
    }
  }
  const revisions=new Map(requirements.map(row=>[row.key,row.revision]));
  const placementInput=row=>({requirement:{...row,revision:revisions.get(row.key)},
    blueprint:blueprint.map(({id,domain,outcome,inScope,outOfScope})=>({id,domain,outcome,inScope,outOfScope})),project:identityProject});
  let placements=await stageItems(infer,'placement',byInput,placementInput,batch=>place(batch,true));
  const missing=placements.filter(row=>row.epic==='UNMAPPED'&&!row.needsReview);
  if(missing.length){
    progress('Rechecking requirements without an Epic');
    const byKey=new Map(byInput.map(row=>[row.key,row]));
    const extensionPrompt='Review the requirements that did not fit the fixed broad Epic blueprint. Extend it only if they together justify '+
      'a distinct broad independently acceptable outcome. Prefer explicit unresolved ambiguity to a component-sized Epic. '+
      'Return only additional epics, or an empty epics array, with the full outcome fields.';
    try{
      const answer=await invoke(extensionPrompt,{project:projectBrief,blueprint,
        unmetNeeds:missing.map(row=>({requirement:byKey.get(row.key),reason:row.reason}))},infer,blueprintSchema);
      if(answer?.epics?.length){
        const extra=normalizeBlueprint(answer).map((group,index)=>({...group,id:'E'+(blueprint.length+index+1)}))
          .filter(group=>!blueprint.some(old=>scopeText(old.title)===scopeText(group.title)));
        if(extra.length){
          blueprint=[...blueprint,...extra];
          const retry=new Map((await place(byInput.filter(row=>missing.some(item=>item.key===row.key)))).map(row=>[row.key,row]));
          placements=placements.map(row=>retry.get(row.key)??row);
        }
      }
    }catch(error){if(!retryableOutput(error))throw error;}
  }
  const epics=blueprint.map(({id,...metadata})=>{
    const requirementKeys=placements.filter(row=>row.epic===id).map(row=>row.key).sort();
    return {...metadata,key:candidateKey(requirementKeys),blueprintId:id,requirementKeys,aliases:[],existing:false};
  }).filter(row=>row.requirementKeys.length);
  return {epics,blueprint,blueprintContext,placements,unmapped:placements.filter(row=>row.epic==='UNMAPPED')};
}

const comparisonPrompt='Compare the delivery outcomes and requirement ownership of each supplied pair independently. '+
  'Titles are aliases, not proof of equivalence. Preserve actors, objects, constraints and exclusions. '+
  'Return JSON {relationships:{P1:{relationship,subsetKey,reason}}} using every supplied pair ID as a key. '+
  'EQUIVALENT means the same independently deliverable outcome. SUBSET means fully contained implementation scope. '+
  'PARTIAL_OVERLAP means duplicated implementation responsibility, beyond shared terminology. COMPLEMENTARY means different work contributing to a common outcome. '+
  'DEPENDENCY means a prerequisite output. SHARED_CONTEXT means common entities, platform or terminology without duplicated implementation. DISTINCT means independent outcomes. '+
  'A prerequisite, an interface, shared tooling and cross-cutting constraints do not by themselves show overlapping delivery. '+
  'For SUBSET, subsetKey is the narrower Epic ID. For DEPENDENCY it may identify the dependent Epic. '+
  'For COMPLEMENTARY optionally provide broader with full outcome fields only if both can share one concrete independent completion condition. '+
  'Use NONE outside containment or a directed dependency. Explain the actual differing or shared scope. '+
  'Incomplete tracker scope is not evidence that two outcomes are equivalent.';

async function comparePairs(candidates,infer,progress){
  const result=[];
  async function compareLargePair(epics,pair){
    const scopes=epics.map(({requirements,...scope})=>scope);
    const evidence=epics.flatMap(epic=>epic.requirements.map(requirement=>({owner:epic.key,...requirement})));
    const evidencePrompt='Summarize the shared, different, conditional and contradictory obligations in this '+
      'evidence batch for the two outcomes. Preserve quantitative and negative constraints. Return JSON {findings:string}.';
    async function examine(batch){
      try{
        const answer=await invoke(evidencePrompt,{scopes,evidence:batch},infer);
        if(!text(answer?.findings))throw Error('Invalid Epic evidence comparison.');
        return [answer.findings.trim()];
      }catch(error){
        if(batch.length<=1||!['PLANNING_CONTEXT','INVALID_MODEL_JSON'].includes(error.code))throw error;
        const middle=Math.ceil(batch.length/2);
        return [...await examine(batch.slice(0,middle)),...await examine(batch.slice(middle))];
      }
    }
    let findings=await examine(evidence);
    if(findings.length>1){
      const reducePrompt='Combine these requirement comparison findings. Retain contradictions, scope distinctions, '+
        'limits and uncertainty. Return JSON {findings:string}.';
      while(findings.length>1){
        const combined=[];
        for(const chunk of split(findings,2)){
          if(chunk.length===1){combined.push(chunk[0]);continue;}
          const answer=await invoke(reducePrompt,{findings:chunk},infer);
          if(!text(answer?.findings))throw Error('Invalid combined Epic evidence.');
          combined.push(answer.findings.trim());
        }
        findings=combined;
      }
    }
    return invoke(comparisonPrompt,{epics:scopes,pairs:[pair],findings},infer,pairSchema([pair]));
  }
  async function compare(batch){
    const byKey=new Map(),back=new Map();
    function token(epic){
      if(!byKey.has(epic.key)){
        const key='E'+(byKey.size+1);
        byKey.set(epic.key,{key,title:epic.title,outcome:epic.outcome,aliases:epic.aliases,domain:epic.domain,inScope:epic.inScope,outOfScope:epic.outOfScope,requirements:epic.requirementKeys});
        back.set(key,epic.key);
      }
      return byKey.get(epic.key).key;
    }
    const input=batch.map(({detailLeft,detailRight},index)=>({
      id:'P'+(index+1),left:token(detailLeft),right:token(detailRight),
    }));
    const epics=[...byKey.values()];
    try{
      let reply;
      try{reply=await invoke(comparisonPrompt,{epics,pairs:input},infer,pairSchema(input));}
      catch(error){
        if(batch.length!==1||error.code!=='PLANNING_CONTEXT')throw error;
        reply=await compareLargePair(epics,input[0]);
      }
      const values=reply?.relationships;
      if(!values||Object.keys(values).length!==batch.length)throw Error('Invalid Epic pair comparison response.');
      const comparisons=input.map(pair=>{
        const item=values[pair.id];
        if(!relations.has(item?.relationship)||!text(item.reason)||
          item.relationship==='SUBSET'&&![pair.left,pair.right].includes(item.subsetKey))
          throw Error('Invalid Epic pair comparison response.');
        return {...item,subsetKey:back.get(item.subsetKey)??null};
      });
      result.push(...batch.map((pair,index)=>({...pair,...comparisons[index]})));
    }catch(error){
      if(!retryableOutput(error)&&!/Invalid (?:Epic pair|Epic evidence|combined Epic evidence)/.test(error.message))throw error;
      if(batch.length===1){
        result.push({...batch[0],relationship:'NEEDS_REVIEW',reason:error.message});
        return;
      }
      const middle=Math.ceil(batch.length/2);
      await compare(batch.slice(0,middle));
      await compare(batch.slice(middle));
    }
  }
  const semanticScope=epic=>({key:epic.key,outcome:epic.outcome,domain:epic.domain,inScope:epic.inScope,
    outOfScope:epic.outOfScope,requirements:epic.requirementKeys});
  return stageItems(infer,'overlap',candidates,pair=>[semanticScope(pair.detailLeft),semanticScope(pair.detailRight)],async batch=>{
    progress('Evaluating Epic overlaps',{completed:result.length,total:candidates.length,unit:'candidate pairs evaluated'});
    const start=result.length;await compare(batch);
    // Store verdicts only; reconstruct live scopes so old metadata never leaks into a new plan.
    return result.slice(start).map(({relationship,reason,subsetKey,broader})=>({relationship,reason,subsetKey,broader}));
  }).then(values=>values.map((value,index)=>({...candidates[index],...value})));
}

function existingEpics(registry,previous=[]){
  return registry.map(row=>{
    const key=trackerKey(row);
    const known=previous.find(epic=>epic.trackerKey===key||row.planning_epic_id&&epic.epicId===row.planning_epic_id);
    return {key,title:row.title,outcome:text(row.outcome)||text(known?.outcome),
      aliases:sortedKeys([...(known?.aliases??[]),known?.title].filter(Boolean)),
      requirementKeys:known?.requirementKeys??[],existing:true,trackerId:Number(row.tracker_wp_id),
      epicId:row.planning_epic_id??null,lockVersion:row.lock_version};
  });
}

async function relationships(epics,requirements,embeddings,infer,progress,decisions=[],savedPlan){
  if(epics.length<2)return {comparisons:[],comparedPairs:0};
  const requirementText=new Map(requirements.map(row=>[row.key,{text:row.text,supportingVariants:requirementVariants(row)}]));
  const vectors=await embeddings.vectors(epics.map(epic=>JSON.stringify({title:epic.title,outcome:epic.outcome})));
  const pairs=[];
  for(let i=0;i<epics.length;i++)for(let j=i+1;j<epics.length;j++)pairs.push([i,j]);
  const proposed=[];
  let id=0;
  let screened=0;
  for(const batch of split(pairs,2048)){
    progress('Screening Epic overlaps',{completed:screened,total:pairs.length,unit:'pairs checked'});
    const scores=await embeddings.cosine(vectors,batch);
    for(const [index,[i,j]] of batch.entries()){
      const left=epics[i],right=epics[j],score=scores[index];
      const aliases=new Set([left.title,...left.aliases].map(scopeText));
      const shared=left.requirementKeys.filter(key=>right.requirementKeys.includes(key));
      const matchedAlias=[right.title,...right.aliases].some(value=>aliases.has(scopeText(value)));
      if((!left.existing&&!right.existing)||score>=embeddings.overlap||matchedAlias||shared.length){
        const enrich=epic=>({...epic,requirementKeys:epic.requirementKeys.map(key=>({key,...requirementText.get(key)}))});
        proposed.push({id:String(++id),left,right,detailLeft:enrich(left),detailRight:enrich(right),score,shared,
          similarity:score>=embeddings.strong?'STRONG':score>=embeddings.overlap?'OVERLAP':'LOW'});
      }
    }
    screened+=batch.length;
  }
  const reviewed=[],pending=[];
  for(const pair of proposed){
    const identity=decisionIdentity(pair.left,pair.right,requirements);
    const decision=decisions.find(row=>row.left_key===identity.leftKey&&row.right_key===identity.rightKey&&row.scope_hash===identity.scopeHash);
    const previous=savedPlan?.comparisons?.find(row=>row.leftKey===identity.leftKey&&row.rightKey===identity.rightKey&&row.scopeHash===identity.scopeHash);
    if(decision&&(decision.decision==='REJECT'||previous&&['EQUIVALENT','SUBSET'].includes(previous.relationship))){
      const relationship=previous?.relationship??'DISTINCT';
      reviewed.push({...pair,relationship,reason:previous?.reason??decision.reason,
        subsetKey:relationship==='SUBSET'?(previous.survivor===pair.left.key?pair.right.key:pair.left.key):null});
    }else pending.push(pair);
  }
  return {comparedPairs:pairs.length,comparisons:[...reviewed,...await comparePairs(pending,infer,progress)]};
}

function consolidate(draft,registry,comparisons,requirements,decisions){
  const epics=new Map(draft.epics.map(epic=>[epic.key,{...epic,operation:'CREATE'}]));
  const merges=[], reviews=[], displayed=[];
  const conflicts=draft.unmapped.filter(row=>row.needsReview).map(row=>
    ({kind:'UNRESOLVED_REQUIREMENT',requirementKey:row.key,reason:row.reason}));
  const lookup=new Map(decisions.map(row=>[hash([row.left_key,row.right_key,row.scope_hash]),row]));
  const active=new Set(requirements.map(row=>row.key));
  const suppressed=new Set();
  for(const comparison of comparisons){
    const {left,right,relationship,reason,score,shared,subsetKey,similarity}=comparison;
    const identity=decisionIdentity(left,right,requirements);
    const decision=lookup.get(hash([identity.leftKey,identity.rightKey,identity.scopeHash]));
    const survivor=left.existing!==right.existing?(left.existing?left:right):
      relationship==='SUBSET'?(subsetKey===left.key?right:left):
      left.existing?(left.trackerId<right.trackerId?left:right):(left.key<right.key?left:right);
    displayed.push({...identity,relationship,reason,score,similarity,shared,dependentKey:relationship==='DEPENDENCY'?subsetKey:null,leftOnly:left.requirementKeys.filter(key=>!shared.includes(key)),
      rightOnly:right.requirementKeys.filter(key=>!shared.includes(key)),left:{key:left.key,title:left.title,outcome:left.outcome},
      right:{key:right.key,title:right.title,outcome:right.outcome},survivor:survivor.key,
      decision:decision?{value:decision.decision,reason:decision.reason,author:decision.decided_by,at:decision.decided_at}:null});
    if(decision?.decision==='REJECT')suppressed.add(hash([left.key,right.key].sort()));
    if(decision?.decision==='REJECT'||!scopeBlocking.has(relationship))continue;
    if(relationship==='NEEDS_REVIEW'){
      reviews.push({keys:[left.key,right.key],reason});
      continue;
    }
    if(relationship==='PARTIAL_OVERLAP'){
      reviews.push({keys:[left.key,right.key],reason});
      continue;
    }
    if(left.existing&&right.existing){
      merges.push({...identity,operation:'MERGE',survivor:survivor.key,decision:decision?.decision??null,reason});
      if(decision?.decision!=='ACCEPT')reviews.push({keys:[left.key,right.key],reason});
    }else if(!left.existing&&!right.existing&&relationship==='SUBSET'&&!shared.length&&decision?.decision!=='ACCEPT'){
      suppressed.add(hash([left.key,right.key].sort()));
      reviews.push({keys:[left.key,right.key],reason:'Proposed subset has separate requirement ownership. Review the proposed containment.'});
      merges.push({...identity,operation:'NEEDS_REVIEW',survivor:survivor.key,decision:null,reason});
    }
  }
  const hardPairs=comparisons.filter(pair=>['EQUIVALENT','SUBSET'].includes(pair.relationship)&&
    !suppressed.has(hash([pair.left.key,pair.right.key].sort())));
  const complementary=comparisons.filter(pair=>pair.relationship==='COMPLEMENTARY'&&pair.broader&&
    !pair.left.existing&&!pair.right.existing&&!suppressed.has(hash([pair.left.key,pair.right.key].sort()))&&
    Object.keys(outcomeFields).every(field=>text(pair.broader[field]))&&pair.broader.title.length<=180);
  const mergePairs=[...hardPairs,...complementary];
  // Combine draft scopes only after checking every cross-group relationship. Existing identities remain anchored.

  const clusters=new Map([...epics.keys()].map(key=>[key,key]));
  const representative=key=>clusters.get(key);
  for(const pair of mergePairs){
    if(pair.left.existing||pair.right.existing)continue;
    const a=representative(pair.left.key),b=representative(pair.right.key);
    if(a===b)continue;
    const leftMembers=[...clusters].filter(([,value])=>value===a).map(([key])=>key);
    const rightMembers=[...clusters].filter(([,value])=>value===b).map(([key])=>key);
    const cross=leftMembers.flatMap(left=>rightMembers.map(right=>
      mergePairs.find(item=>[item.left.key,item.right.key].includes(left)&&[item.left.key,item.right.key].includes(right)&&
        (item.relationship!=='COMPLEMENTARY'||pair.relationship==='COMPLEMENTARY'&&
          scopeText(item.broader.outcome)===scopeText(pair.broader.outcome)))));

    // Avoid transitive merge through an equivalent intermediary when scopes have an unresolved relationship.
    if(cross.some(item=>!item)){
      if(pair.relationship==='COMPLEMENTARY')continue;
      reviews.push({keys:[a,b],reason:'Equivalent or subset relationships disagree across these candidate scopes.'});
      continue;
    }
    const preferred=pair.relationship==='SUBSET'?
      (pair.subsetKey===pair.left.key?b:a):(a<b?a:b);
    const removed=preferred===a?b:a;
    const target=epics.get(preferred),other=epics.get(removed);
    const priorTitle=target.title;
    if(pair.relationship==='COMPLEMENTARY')Object.assign(target,Object.fromEntries(Object.keys(outcomeFields).map(field=>[field,text(pair.broader[field])])));
    target.requirementKeys=sortedKeys([...target.requirementKeys,...other.requirementKeys]);
    target.aliases=sortedKeys([...target.aliases,priorTitle,other.title,...other.aliases]);
    target.creationReason=[target.creationReason,other.creationReason].filter(Boolean).join(' ');
    epics.delete(removed);
    for(const [key,value] of clusters)if(value===removed)clusters.set(key,preferred);
  }
  const reused=new Map();
  for(const [key,epic] of epics){
    const matches=new Map();
    for(const pair of hardPairs){
      const existing=pair.left.existing?pair.left:pair.right.existing?pair.right:null;
      const proposed=existing===pair.left?pair.right:pair.left;
      if(!existing||proposed.existing||representative(proposed.key)!==key)continue;
      matches.set(existing.key,{existing,update:pair.relationship==='SUBSET'&&pair.subsetKey===existing.key});
    }
    if(matches.size>1){
      epic.operation='NEEDS_REVIEW';
      conflicts.push({kind:'MULTIPLE_REUSE_CANDIDATES',epicKey:key,candidates:[...matches.keys()]});
    }else if(matches.size===1){
      const {existing,update}=[...matches.values()][0];
      const target=reused.get(existing.key);
      if(target){
        target.operation='NEEDS_REVIEW';
        epic.operation='NEEDS_REVIEW';
        conflicts.push({kind:'MULTIPLE_OUTCOMES_FOR_EXISTING_EPIC',epicKey:key,candidates:[target.key,existing.key]});
        continue;
      }
      epic.operation=update?'UPDATE':'REUSE';
      epic.trackerKey=existing.key;
      epic.trackerId=existing.trackerId;
      epic.epicId=existing.epicId;
      epic.aliases=sortedKeys([...epic.aliases,existing.title,...existing.aliases]);
      epic.requirementKeys=sortedKeys([...epic.requirementKeys,...existing.requirementKeys.filter(requirement=>active.has(requirement))]);
      reused.set(existing.key,epic);
    }else{
      const unclear=comparisons.find(pair=>{
        const proposed=pair.left.existing?pair.right:pair.left;
        const existing=pair.left.existing?pair.left:pair.right.existing?pair.right:null;
        return existing&&!proposed.existing&&representative(proposed.key)===key&&!existing.outcome&&
          scopeText(existing.title)===scopeText(proposed.title)&&
          !suppressed.has(hash([existing.key,proposed.key].sort()));
      });
      if(!epic.creationReason||unclear){
        epic.operation='NEEDS_REVIEW';
        conflicts.push({kind:unclear?'UNVERIFIABLE_EXISTING_SCOPE':'MISSING_CREATION_JUSTIFICATION',epicKey:key});
      }
    }
  }
  const owners=new Map();
  for(const epic of epics.values()){
    if(epic.operation==='CREATE'){
      const members=[...clusters].filter(([,value])=>value===epic.key).map(([key])=>key);
      const related=displayed.filter(pair=>members.some(key=>[pair.leftKey,pair.rightKey].includes(key))&&
        [pair.leftKey,pair.rightKey].some(key=>key.startsWith('TRACKER-')));
      if(related.length)epic.creationReason+=' Tracker comparison: '+related.map(pair=>pair.reason).join(' ');
    }
    const originalKey=epic.key;
    epic.key=epic.trackerKey??candidateKey(epic.requirementKeys);
    epic.candidateKeys=[...clusters].filter(([,key])=>key===originalKey).map(([member])=>member).sort();
    for(const key of epic.requirementKeys){
      if(owners.has(key))conflicts.push({kind:'OWNERSHIP_CONFLICT',requirementKey:key,candidates:[owners.get(key),epic.key]});
      owners.set(key,epic.key);
    }
  }
  const groups=[...epics.values()].sort((a,b)=>a.key.localeCompare(b.key));
  const byCandidate=new Map(groups.flatMap(group=>group.candidateKeys.map(key=>[key,group.key])));
  const blockedPairs=new Set(reviews.filter(row=>row.keys.length===2).map(row=>hash([...row.keys].sort())));
  for(const pair of displayed){
    const leftResult=byCandidate.get(pair.leftKey)??pair.leftKey,rightResult=byCandidate.get(pair.rightKey)??pair.rightKey;
    const combined=leftResult===rightResult;
    pair.resolution=combined?'CONSOLIDATED':pair.decision?.value==='REJECT'?'REVIEWED_SEPARATE':
      pair.decision?.value==='ACCEPT'&&!blockedPairs.has(hash([pair.leftKey,pair.rightKey]))?'REVIEWED_ACCEPTED':
      scopeBlocking.has(pair.relationship)?'UNRESOLVED':'INFORMATIONAL';
    pair.blocking=pair.resolution==='UNRESOLVED';
    if(pair.blocking&&!blockedPairs.has(hash([pair.leftKey,pair.rightKey])))
      reviews.push({keys:[pair.leftKey,pair.rightKey],reason:pair.reason});
  }
  for(const pair of displayed.filter(row=>row.relationship==='DEPENDENCY'&&row.dependentKey)){
    const dependent=byCandidate.get(pair.dependentKey)??pair.dependentKey;
    const prerequisite=pair.dependentKey===pair.leftKey?pair.rightKey:pair.leftKey;
    const group=groups.find(row=>row.key===dependent),upstream=byCandidate.get(prerequisite)??prerequisite;
    if(group&&dependent!==upstream)group.dependencies=sortedKeys([...(group.dependencies??[]),upstream]);
  }
  return {groups,requirements,registry,comparisons:displayed,merges,reviews,conflicts,
    decisionHistory:decisions.map(({left_key,right_key,scope_hash,decision,reason,decided_by,decided_at})=>
      ({leftKey:left_key,rightKey:right_key,scopeHash:scope_hash,decision,reason,author:decided_by,at:decided_at})),
    unmapped:draft.unmapped.filter(row=>!owners.has(row.key)),
    counts:{existing:registry.length,proposed:draft.epics.length,groups:groups.length}};
}

function validateStructure(groups,requirements){
  const keys=new Set(requirements.map(row=>row.key)),owners=new Map(),conflicts=[];
  if(keys.size!==requirements.length||requirements.some(row=>!text(row?.key)))throw Error('Canonical requirement identities must be unique.');
  for(const group of groups)for(const key of group.requirementKeys){
    if(!keys.has(key))throw Error('Epic structure references an unknown canonical requirement.');
    const matches=owners.get(key)??[];
    matches.push(group.key);owners.set(key,matches);
  }
  for(const key of keys){
    const matches=owners.get(key)??[];
    if(matches.length!==1)conflicts.push({kind:matches.length?'OWNERSHIP_CONFLICT':'UNMAPPED_REQUIREMENT',
      requirementKey:key,candidates:matches,reason:matches.length?'Multiple primary owners':'No primary owner'});
  }
  return conflicts;
}

async function reviewOwnership(result,project,infer,progress){
  const available=new Map(result.groups.map(group=>[group.key,group]));
  const requirements=new Map(result.requirements.map(row=>[row.key,row]));
  const candidates=result.placements.filter(item=>item.validation==='SINGLE_OWNER');
  const prompt='Audit ownership against requirement purpose and the assigned Epic completion condition and exclusions. '+
    'Return FIT if this scope itself delivers the obligation, DEPENDENCY_ONLY if it merely consumes or enables it, '+
    'MISMATCH when a material obligation belongs elsewhere, and UNCLEAR when evidence does not establish responsibility. '+
    'Common terms or a named service are insufficient. Return verdicts keyed by each local ID with a concrete reason.';
  async function review(batch){
    const ids=batch.map((_,i)=>'R'+(i+1));
    const scopes=[...new Set(batch.map(item=>item.epicId))].map((key,i)=>({key,id:'E'+(i+1)}));
    const aliases=new Map(scopes.map(item=>[item.key,item.id]));
    const checks=batch.map((item,i)=>{const row=requirements.get(item.key);return {
      id:ids[i],owner:aliases.get(item.epicId),text:row.text,evidence:requirementVariants(row),assignmentReason:item.reason,
    };});
    const verdict={type:'object',required:['status','reason'],properties:{status:{type:'string',enum:['FIT','DEPENDENCY_ONLY','MISMATCH','UNCLEAR']},reason:stringSchema}};
    try{
      const response=await invoke(prompt,{project:{name:project.name,brief:project.brief},checks,
        scopes:scopes.map(({id,key})=>({id,...Object.fromEntries(Object.keys(outcomeFields).filter(f=>f!=='creationReason').map(f=>[f,available.get(key)[f]]))}))},
      infer,{type:'object',required:['verdicts'],properties:{verdicts:{type:'object',additionalProperties:false,
        required:ids,properties:Object.fromEntries(ids.map(id=>[id,verdict]))}}},batch.map(item=>item.key));
      if(Object.keys(response?.verdicts??{}).length!==ids.length||ids.some(id=>
        !verdict.properties.status.enum.includes(response?.verdicts?.[id]?.status)||!text(response?.verdicts?.[id]?.reason)))
        throw Object.assign(Error('Incomplete ownership review.'),{code:'INVALID_MODEL_JSON'});
      return batch.map((item,i)=>({key:item.key,...response.verdicts[ids[i]]}));
    }catch(error){
      if(!retryableOutput(error))throw error;
      if(batch.length===1)return [{key:batch[0].key,status:'UNCLEAR',reason:error.message}];
      const mid=Math.ceil(batch.length/2);
      return [...await review(batch.slice(0,mid)),...await review(batch.slice(mid))];
    }
  }
  return stageItems(infer,'ownership',candidates,item=>{
    const group=available.get(item.epicId),row=requirements.get(item.key);
    return {requirement:row,assignment:{key:item.key,owner:item.epicId},
      scope:Object.fromEntries(['outcome','domain','inScope','outOfScope'].map(key=>[key,group[key]])),
      project:{name:project.name,brief:project.brief}};
  },async batch=>{
    progress('Validating ownership',{completed:0,total:candidates.length,unit:'requirements checked'});
    return review(batch);
  });
}


async function planProject({requirements,registry,previous=[],project={},decisions=[],embeddings,infer=chat,model=null,progress=()=>{},savedPlan,fullReplan=false}){
  if(fullReplan&&infer.lookup)infer.bypass=true;
  validateStructure([],requirements);
  const existing=existingEpics(registry,previous);
  progress('Drafting Epics',{completed:0,total:requirements.length,unit:'requirements reviewed'});
  const draft=await planDrafts(requirements,existing,project,infer,progress,savedPlan,fullReplan);
  progress('Comparing Epic scopes for overlaps');
  const {comparisons,comparedPairs}=await relationships([...existing,...draft.epics],requirements,embeddings,infer,progress,decisions,savedPlan);
  const result=consolidate(draft,existing,comparisons,requirements,decisions);
  for(const issue of validateStructure(result.groups,requirements)){
    if(!result.conflicts.some(row=>row.requirementKey===issue.requirementKey))result.conflicts.push(issue);
  }
  const mapping=new Map(draft.placements.map(row=>[row.key,row]));
  const placements=requirements.map(({key})=>{
    const assignment=mapping.get(key),owners=result.groups.filter(group=>group.requirementKeys.includes(key));
    return {key,epicId:owners.length===1?owners[0].key:null,initialBlueprintId:assignment?.epic,
      reason:assignment?.reason??'No valid placement',validation:owners.length===1?'SINGLE_OWNER':owners.length?'CONFLICT':'UNMAPPED'};
  });
  progress('Validating requirement ownership');
  const ownershipReview=await reviewOwnership({...result,placements},project,infer,progress);
  const reviewByKey=new Map(ownershipReview.map(row=>[row.key,row]));
  for(const entry of placements){
    const review=reviewByKey.get(entry.key);
    if(!review)continue;
    entry.scopeReview=review;
    if(review.status!=='FIT'){
      entry.validation='NEEDS_REVIEW';
      result.conflicts.push({kind:'OWNERSHIP_CONFLICT',requirementKey:entry.key,epicKey:entry.epicId,reason:review.reason});
    }
  }
  const oldRequirements=new Map((savedPlan?.requirements??[]).map(row=>[row.key,hash(canonicalInput(row))]));
  const changed=requirements.filter(row=>oldRequirements.get(row.key)!==hash(canonicalInput(row))).map(row=>row.key);
  const deleted=(savedPlan?.requirements??[]).filter(row=>!requirements.some(item=>item.key===row.key)).map(row=>row.key);
  const affectedKeys=new Set([...changed,...deleted]);
  const affectedEpics=sortedKeys([...(savedPlan?.groups??[]),...result.groups]
    .filter(group=>group.requirementKeys.some(key=>affectedKeys.has(key))).map(group=>group.key));
  const matchesDecision=decision=>result.comparisons.some(pair=>pair.leftKey===decision.leftKey&&
    pair.rightKey===decision.rightKey&&pair.scopeHash===decision.scopeHash);
  const decisionHistory=result.decisionHistory.map(decision=>({...decision,status:matchesDecision(decision)?'MATCHED':
    result.decisionHistory.some(other=>other.leftKey===decision.leftKey&&other.rightKey===decision.rightKey&&matchesDecision(other))?
      'SUPERSEDED':'NEEDS_RE_REVIEW'}));
  const materialScopeChanged=Boolean(savedPlan&&hash(savedPlan.groups.map(normalizedScope).sort())!==hash(result.groups.map(normalizedScope).sort()));
  for(const decision of decisionHistory.filter(row=>row.status==='NEEDS_RE_REVIEW')){
    const pair=result.comparisons.find(row=>row.leftKey===decision.leftKey&&row.rightKey===decision.rightKey);
    if(pair&&!pair.decision&&['EQUIVALENT','SUBSET'].includes(pair.relationship)){
      pair.blocking=true;pair.resolution='UNRESOLVED';
      result.conflicts.push({kind:'DECISION_NEEDS_RE_REVIEW',keys:[decision.leftKey,decision.rightKey],
        reason:'A recorded reviewer decision needs re-review because its Epic scope changed.'});
    }
  }
  const checked=infer.stats?(infer.stats.stages.placement?.checked??0)+(infer.stats.stages.placement?.failed??0):changed.length;
  const counts={reused:requirements.length-checked,changed:Math.max(changed.length+deleted.length,checked),checked,
    modelCalls:infer.stats?.modelCalls??null};
  progress(counts.reused+' reused · '+counts.checked+' of '+counts.changed+' changed requirements checked · '+counts.modelCalls+' model calls',counts);
  return {...result,decisionHistory,comparedPairs,blueprint:draft.blueprint,placements,ownershipReview,incremental:{...counts,changedCount:counts.changed,changed,deleted,affectedEpics,materialScopeChanged,fullReplan},planning:{promptVersion,model,blueprintContext:draft.blueprintContext,checkpointKeys:[...(infer.usedKeys??[])],
    inputHash:hash([requirements,registry,previous,project,decisions]),contextTokens,outputTokens,temperature:0.2}};
}

module.exports={planProject,consolidate,validateStructure,decisionIdentity,candidateKey,invoke,contextTokens,promptVersion};

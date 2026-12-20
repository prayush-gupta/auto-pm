const {randomUUID}=require('node:crypto');
const {hash}=require('../planning-modes.cjs');
const {approvedSources}=require('../reconciliation.cjs');
const {schemas,validate}=require('./contracts.cjs');
const prompts=require('./prompts.cjs');
const projectPrompts=require('../project-prompts/planning-integration.cjs');
const tokens=value=>Math.ceil(Buffer.byteLength(typeof value==='string'?value:JSON.stringify(value))/3);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function configuration(tuning){
 if(tuning?.profile){const context=tuning.contextTokens,output=Math.min(tuning.outputTokens,context-2048);return {profile:tuning.profile,context,sourceCap:Math.max(256,context-output-2048),output,temperature:tuning.temperature,attempts:1+tuning.maxRepairs};}
 const context=Math.min(16384,Number(process.env.AUTO_PM_PROPOSAL_CONTEXT||16384));
 const ceiling=Number(process.env.AUTO_PM_PROPOSAL_BATCH_TOKENS||10000);
 return {context,sourceCap:Math.min(ceiling,Math.floor(context*.25)),output:Math.min(8192,Math.floor(context*.4)),temperature:.15,attempts:3};
}
function sections(sources,cap){
 const result=[];
 for(const source of sources){
  const paragraphs=String(source.text||'').split(/\n\s*\n|(?=^#{1,6} )/m);let text='',index=0;
  const flush=()=>{if(text.trim()){result.push({sectionId:source.id+':'+(++index)+':'+hash(text).slice(0,12),text:text.trim(),sourceId:source.id,revision:hash(source.text||'')});text='';}};
  for(const paragraph of paragraphs){
   if(tokens(paragraph)>cap){flush();let remaining=paragraph;while(remaining){let size=Math.min(remaining.length,cap);while(tokens(remaining.slice(0,size))>cap)size=Math.floor(size*.9);text=remaining.slice(0,size);flush();remaining=remaining.slice(size);}}
   else{if(tokens(text+'\n\n'+paragraph)>cap)flush();text+=(text?'\n\n':'')+paragraph;}
  }flush();
 }return result;
}
function batches(sections,cap){const groups=[];let current=[];for(const section of sections){if(current.length&&tokens([...current,section])>cap){groups.push(current);current=[];}current.push(section);}if(current.length)groups.push(current);return groups;}
function sourceSnapshot(project,modelContext=false){return approvedSources(project).map(s=>{const text=modelContext?require('../context-pipeline/page.cjs').parse(s.text||'').source:s.text||'';return {id:s.id,revision:hash(text),title:s.title||'',text};}).sort((a,b)=>a.id.localeCompare(b.id));}
function ensureReferences(output,allowed){for(const item of output.epics||output.stories||[]){for(const ref of item.references)if(!allowed.has(ref.sectionId))throw Error('Unknown source section: '+ref.sectionId);for(const u of item.uncertainty)for(const ref of u.references)if(!allowed.has(ref.sectionId))throw Error('Unknown uncertainty reference');}for(const u of output.uncertainty)for(const ref of u.references)if(!allowed.has(ref.sectionId))throw Error('Unknown uncertainty reference');}
async function project(db,id){const p=(await db.query('SELECT id,name,content,parent_project_id,workspace_id FROM pm_workspace.features WHERE id=$1',[id])).rows[0];if(!p)throw Error('Unknown Feature');return p;}
async function run(db,id){const r=(await db.query('SELECT * FROM pm_proposal.runs WHERE id=$1',[id])).rows[0];if(!r)throw Error('Unknown planning run');return r;}
async function freshSources(db,r){if(r.snapshot.foundationReset)throw Error('STALE: Foundation pipeline was reset; recreate the planning stage.');const p=await project(db,r.project);if(hash(sourceSnapshot(p,r.snapshot.contextSourceVersion===1))!==r.snapshot.sourceHash)throw Error('STALE: approved documentation changed');if(r.snapshot.sharedFoundation)await require('../shared-foundation.cjs').assertSelection(db,r.project,r.snapshot.sharedFoundation);if(r.snapshot.bootstrapPlanId){const plan=await require('../bootstrap/state.cjs').approved(db,r.project,'development-plan');if(plan?.id!==r.snapshot.bootstrapPlanId)throw Error('STALE: approved development plan changed');}if(r.parent){const parent=await run(db,r.parent);await fresh(db,parent);if(parent.revision!==r.snapshot.parentRevision||!parent.approval||parent.approval.revision!==parent.revision)throw Error('STALE: Epic proposal changed');}return p;}
async function fresh(db,r){const p=await freshSources(db,r);if(r.snapshot.promptConfigurations&&!projectPrompts.enabled())throw Object.assign(Error('Project-scoped planning execution is disabled.'),{code:'PROMPTS_NOT_ENABLED',status:503});if(projectPrompts.enabled())await projectPrompts.fresh(db,r);return p;}
async function start(db,projectId,stage,epicId,parentBinding,seed={},outline){
 if(!['epics','consolidation','stories'].includes(stage))throw Error('Unknown planning stage');
 if(stage!=='epics'&&(!parentBinding?.id||!parentBinding?.revision))throw Error('Select the exact approved parent run and revision');
 const p=await project(db,projectId),modelContext=false,sources=sourceSnapshot(p,modelContext);if(!sources.length)throw Error('No approved documentation');
 let parent=null,epic=null;
 if(stage==='consolidation'&&parentBinding){parent=await run(db,parentBinding.id);if(parent.project!==projectId||parent.stage!=='epics'||parent.state!=='complete'||parent.revision!==parentBinding.revision||parent.approval?.revision!==parent.revision)throw Error('STALE: exact approved parent required');await fresh(db,parent);}

 if(stage==='stories'){
  const candidates=(await db.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND stage='consolidation' AND id=$2 AND revision=$3 AND state='complete' AND approval IS NOT NULL AND NOT(snapshot ? 'foundationReset')",[projectId,parentBinding.id,parentBinding.revision])).rows;
  parent=candidates.find(r=>r.output.epics.some(e=>e.id===epicId));if(!parent)throw Error('Approve the consolidated Epics before Story Planning');await fresh(db,parent);epic=parent.output.epics.find(e=>e.id===epicId);
  if(parent.output.pipeline==='work-first-v1'){const existing=(await db.query("SELECT * FROM pm_proposal.runs WHERE parent=$1 AND stage='stories' AND snapshot->>'parentRevision'=$2 AND snapshot->'epic'->>'id'=$3 ORDER BY created_at DESC LIMIT 1",[parent.id,parent.revision,epicId])).rows[0];if(!existing)throw Error('Approve the complete master plan before opening its reporting stories');return existing;}
 }
 const bootstrap=require('../bootstrap/state.cjs');
 const foundationPlan=stage==='epics'?await bootstrap.approved(db,projectId,'development-plan'):null;
 if(stage==='consolidation'&&parent?.snapshot.bootstrapPlanId){
  const plan=await bootstrap.approved(db,projectId,'development-plan');
  await require('../bootstrap/publication.cjs').verifyDevelopmentPlan(db,projectId,plan,outline);
 }
 let approvedManifest,developmentPlanSource;
 if(stage==='epics'&&p.content.bootstrap?.runId&&!foundationPlan)throw Error('Approve the current Bootstrap development plan before Epic planning.');
 if(foundationPlan){
  await require('../bootstrap/publication.cjs').verifyDevelopmentPlan(db,projectId,foundationPlan,outline);
  const candidate=await bootstrap.candidate(db,projectId,foundationPlan.attempt_id);
  approvedManifest=await bootstrap.approved(db,projectId,'stack-manifest');
  if(!approvedManifest)throw Error('Approve the current stack manifest before Epic planning.');
  developmentPlanSource=candidate.progress.publication['development-plan'].id;
  const shared=candidate.artifacts.find(a=>a.logical_id==='shared-foundation-prerequisite');
  seed={...seed,bootstrapPlanId:foundationPlan.id,developmentItems:foundationPlan.content.features,
   manifestId:approvedManifest.id,manifestHash:approvedManifest.content_hash,selectedArchitecture:approvedManifest.content.patternBinding?.selectedProfileId||null,
   ...(shared?{sharedFoundation:shared.content}:{})};
 }
 if(parent?.snapshot.sharedFoundation)seed={...seed,sharedFoundation:parent.snapshot.sharedFoundation};
 const system=(await db.query('SELECT settings FROM pm_workspace.app_config WHERE id=1')).rows[0]?.settings||{};
 let tuning=require('../public/execution-settings.js').expand(system.executionSettings,p.content.settings?.executionSettings);
 if(tuning.profile&&Object.values(tuning).includes('auto')){const context=await require('../profile-capacity.cjs').capacity(process.env.AUTO_PM_PROPOSAL_MODEL||system.chatModel||'gemma4:12b-16k',system.ollamaUrl||process.env.OLLAMA_URL||'http://host.docker.internal:11434');tuning=require('../profile-capacity.cjs').materialize(tuning,context);}
 const config=configuration(tuning),sectionList=parent?parent.snapshot.sections:sections(sources,config.sourceCap),snapshot={sourceHash:hash(sources),sources,sections:sectionList,config,model:process.env.AUTO_PM_PROPOSAL_MODEL||'gemma4:12b-16k',modelDigest:null,prompts:{},parentRevision:parent?.revision||null,epic,originalEpics:stage==='consolidation'?parent.output.epics:null,pipeline:'work-first-v1',scopeContractVersion:4,foundationItems:parent?.snapshot.foundationItems||foundationPlan?.content.foundation||[],manifestId:parent?.snapshot.manifestId||null,initiativeQuestions:parent?.output.uncertainty||[]};

 Object.assign(snapshot,seed);
 if(foundationPlan){
  const bound=require('./bootstrap-initiatives.cjs').bind(projectId,foundationPlan.content.features,
   foundationPlan.content.foundation,snapshot.sections,
   {plan:developmentPlanSource,requirements:p.content.bootstrap?.approvedSources?.requirements?.id},
   approvedManifest.content.decisions);
  snapshot.foundationItems=bound.foundationItems;
  snapshot.approvedDevelopmentInitiatives=bound.epics;
 }
 snapshot.sharedGuidance=await require('../effective-guidance.cjs').loadGuidance(db,p);snapshot.contracts=structuredClone(schemas);snapshot.contractDigest=hash(snapshot.contracts);
 if(stage==='consolidation'){
  const approved=(await db.query(`SELECT id,revision FROM pm_proposal.runs WHERE project=$1 AND stage='consolidation'
   AND state='complete' AND approval->>'revision'=revision AND NOT(snapshot ? 'foundationReset')
   AND output->>'scopeContractVersion'='4'
   ORDER BY created_at DESC,id DESC LIMIT 1`,[projectId])).rows[0];
  if(approved)snapshot.approvedScope={id:approved.id,revision:approved.revision};
  const prior=(await db.query(`SELECT r.* FROM pm_proposal.runs r WHERE r.project=$1 AND r.stage='consolidation' AND r.approval IS NOT NULL
   AND NOT(r.snapshot ? 'foundationReset') AND EXISTS(SELECT 1 FROM pm_proposal.runs child JOIN pm_proposal.receipts receipt ON receipt.run=child.id WHERE child.parent=r.id AND receipt.tracker_id IS NOT NULL)
   ORDER BY r.created_at DESC,r.id DESC LIMIT 1`,[projectId])).rows[0];
  if(prior)snapshot.amendmentBase={id:prior.id,revision:prior.revision,output:prior.output};
 }
 for(const key of ['epics','stories','merge','consolidate',...require('./work-first-contracts.cjs').keys])snapshot.prompts[key]=await prompts.get(db,key);
 if(snapshot.prompts.masterStories.version>0)snapshot.promptAdoptionWarnings=['Saved global masterStories override is retained; review it for the new small-scope prompt.'];
 if(stage==='epics')snapshot.prompts.epics={...snapshot.prompts.epics,text:snapshot.prompts.epics.text+' This stage extracts the complete GLOBAL INITIATIVE LIST only. Do not categorise initiatives into Epics or combine initiatives here. Epic grouping happens after master stories and their dependencies are drafted. Retain every distinct documented outcome and its source references. Do not manufacture questions from missing grooming details or ask the owner to reapprove documented decisions. '+require('./initiative-sources.cjs').guidance(snapshot.selectedArchitecture)};
 snapshot.promptBuilderVersion='planning-v7-explicit-coverage-4';
 await projectPrompts.pin(db,p,snapshot,stage,seed,parent);
 const closedBinding=await require('../model-bindings.cjs').resolve(db,require('../runtime.cjs').current(),projectId,'backlog',{model:snapshot.model});
 if(closedBinding.provider==='openai_compatible'){snapshot.model=closedBinding.model;snapshot.modelBinding=closedBinding;}
 if(!snapshot.promptConfigurations&&!snapshot.modelBinding)try{const response=await fetch((process.env.OLLAMA_URL||'http://host.docker.internal:11434')+'/api/tags',{signal:require("./../timeout-policy.cjs").signal("workspace.planning-v2.engine.request.1",10000)});const data=await response.json();snapshot.modelDigest=data.models?.find(m=>m.name===snapshot.model)?.digest||null;}catch{}
 if(!snapshot.modelDigest&&!snapshot.modelBinding&&!p.content.planningAcceptanceTest)throw Object.assign(Error('Cannot pin the planning model digest. Restore the local model inventory before starting.'),{code:'PLANNING_MODEL_CHANGED'});
 const logicalKey=hash({stage,parent:parent?.id||null,snapshot});
 const created=(await db.query('INSERT INTO pm_proposal.runs(id,project,stage,parent,snapshot,logical_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *',[randomUUID(),projectId,stage,parent?.id||null,snapshot,logicalKey])).rows[0];
 const saved=created||(await db.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND stage=$2 AND logical_key=$3 AND NOT(snapshot ? 'foundationReset')",[projectId,stage,logicalKey])).rows[0]||(await db.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND stage=$2 AND NOT(snapshot ? 'foundationReset') AND (($3::uuid IS NOT NULL AND parent=$3 AND snapshot->>'parentRevision'=$4) OR ($5::text IS NOT NULL AND snapshot->>'bootstrapPlanId'=$5 AND coalesce(snapshot->>'feedbackKey','')=$6)) ORDER BY created_at DESC LIMIT 1",[projectId,stage,parent?.id||null,parent?.revision||null,seed.bootstrapPlanId||null,seed.feedbackKey||''])).rows[0];
 if(!saved)throw Error('Planning identity conflict');
 if(saved.state!=='complete')await require('./durable-dispatch.cjs').enqueue(db,saved);return saved;
}
async function infer(snapshot,key,input,adapter,correction){
 const schemas=snapshot.contracts||require('./contracts.cjs').schemas;
 const schema=schemas[key+'Output']||schemas[key==='consolidate'?'consolidationOutput':key==='epics'?'epicOutput':key==='stories'?'storyOutput':'mergeOutput'];
 validate(schemas[key+'Input']||schemas[key==='consolidate'?'consolidationInput':key==='epics'?'epicInput':key==='stories'?'storyInput':'mergeInput'],input);
 const originals=[];
 function collect(value){if(Array.isArray(value))value.forEach(collect);else if(value&&typeof value==='object'){if(typeof value.sectionId==='string'&&!originals.includes(value.sectionId))originals.push(value.sectionId);Object.values(value).forEach(collect);}}
 collect(input);
 const aliases=new Map(originals.map((id,i)=>[id,'S'+(i+1)])),reverse=new Map([...aliases].map(([a,b])=>[b,a]));
 if(key==='consolidate')for(const [i,epic] of input.epics.entries()){aliases.set(epic.id,'E'+(i+1));reverse.set('E'+(i+1),epic.id);}
 if(require('./work-first-contracts.cjs').keys.includes(key)){let n=0;const visit=value=>{if(Array.isArray(value))return value.forEach(visit);if(value&&typeof value==='object'){if(typeof value.id==='string'&&!aliases.has(value.id)){const alias='W'+(++n);aliases.set(value.id,alias);reverse.set(alias,value.id);}Object.values(value).forEach(visit);}};visit(input);}
 function translate(value,map){if(Array.isArray(value))return value.map(v=>translate(v,map));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==='reviewFeedback'&&Array.isArray(v)?v.map(text=>{try{return JSON.stringify(translate(JSON.parse(text),map));}catch{return text;}}):k==='reason'&&typeof v==='string'?v.replace(/\b(?:W\d+|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\b/gi,id=>map.get(id)||id):k==='coverage'&&v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([id,refs])=>[map.get(id)||id,Array.isArray(refs)?refs.map(ref=>map.get(ref)||ref):refs])):['sectionId','id','producer','consumer','topicId','workId','obligationId','deliverySliceId'].includes(k)?(map.get(v)||v):['memberIds','affectedItems','workIds','storyIds','obligationIds','sliceIds'].includes(k)&&Array.isArray(v)?v.map(id=>map.get(id)||id):translate(v,map)]));return value;}
 const aliasedInput=translate(input,aliases),outputContract=require('./work-first-contracts.cjs').outputSchema(key,aliasedInput,schemas);
 if(correction)for(const [original,alias] of aliases)correction=correction.replaceAll(original,alias);
 let messages;
 if(snapshot.promptConfigurations?.[key]){
  const config=snapshot.promptConfigurations[key],entry=require('../project-prompts/contracts.cjs').registry.snapshot(config),context=projectPrompts.context(snapshot,aliasedInput,key);
  if(correction&&['sliceStories','sliceQuality','sliceDrafts','sliceCoverage'].includes(key))context.phase.validationFeedback=correction;
  const builder=require('../project-prompts/assemble.cjs'),options={key:config.key,instructions:config.instructions,context,model:config.model,entry,correction};
  messages=(adapter?builder.assemble(options):builder.prepareRetry(options,snapshot.projectId).preview).messages;
  if(!adapter){if(!snapshot.registerPromptCall)throw Error('Saved planning executor admission is required');await snapshot.registerPromptCall(key,context,config);}
 }else{
  if(projectPrompts.enabled()&&!adapter)throw Object.assign(Error('Restart this planning stage under qualified project prompts.'),{code:'PROMPT_RESTART_REQUIRED'});
  messages=[{role:'system',content:snapshot.prompts[key].text+(snapshot.reviewFeedback?'\nOwner requested changes to this plan: '+snapshot.reviewFeedback.reason+'\nRegenerate the proposal incorporating this feedback while preserving approved requirements, architecture, and source grounding. Do not treat a change request as approval.':'')+(correction?'\nPrevious output was rejected: '+correction+' Correct this before responding.':'')+'\nUse only the exact section IDs supplied in this request: '+[...reverse.keys()].filter(id=>id.startsWith('S')).join(', ')+'.\nThe output contract is mandatory: '+JSON.stringify(outputContract)},{role:'user',content:JSON.stringify({...aliasedInput,...(snapshot.sharedGuidance?{sharedGuidance:snapshot.sharedGuidance}:{})})}];
 }
 if((adapter||!snapshot.projectId||!snapshot.runId)&&tokens(messages)+snapshot.config.output+1024>snapshot.config.context)throw Object.assign(Error('Input exceeds model context; reduce the source batch cap'),{code:'PLANNING_CONTEXT_LIMIT'});
 if(adapter){const output=await adapter(key,input);return validate(schema,output);}
 if(!snapshot.projectId||!snapshot.runId)throw Error('Select a saved planning run for brokered inference');
 const data=await require('../grooming-inference.cjs').call('planning-inference',{project_id:snapshot.projectId,run_id:snapshot.runId,key,...(snapshot.executionGeneration?{generation:snapshot.executionGeneration}:{}),model:snapshot.model,context:snapshot.config.context,output:snapshot.config.output,messages});
 if(data.done_reason==='length')throw Object.assign(Error('Model output limit reached; batch needs smaller evidence'),{code:'PLANNING_OUTPUT_LIMIT'});
 return validate(schema,translate(validate(outputContract,JSON.parse(data.message.content)),reverse));
}
async function execute(db,id,adapter){
 let r=await run(db,id);await fresh(db,r);if(projectPrompts.enabled()&&!adapter)await projectPrompts.fresh(db,r);if(r.state==='complete')return r;
 const lock=(await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok',['run:'+id])).rows[0].ok;if(!lock)throw Object.assign(Error('Run already active'),{code:'RUN_ALREADY_ACTIVE'});
 const ownership=require('./execution-owner.cjs');let owner,timer,heartbeatError;
 try{
  r=await run(db,id);await fresh(db,r);if(r.state==='complete')return r;
  owner=await ownership.claim(db,id);
  await require('./durable-dispatch.cjs').claim(db,r,owner);
  require('./fault-injection.cjs').checkpoint('after-claim');
  timer=setInterval(()=>{ownership.heartbeat(db,owner).then(()=>require('./durable-dispatch.cjs').heartbeat(db,owner)).catch(error=>{heartbeatError=error;});},20000);timer.unref();
  const p=await project(db,r.project),s={...(r.snapshot.promptConfigurations?await projectPrompts.load(db,r):r.snapshot),executionGeneration:owner.token},allowed=new Set(s.sections.map(x=>x.sectionId));let completed=0;
  let currentProgress={executionGeneration:s.executionGeneration};
  // Prompts are pinned in the persisted snapshot; retries never silently upgrade them.
  if(!adapter){if(s.modelBinding){const current=await require('../model-bindings.cjs').resolve(db,require('../runtime.cjs').current(),r.project,'backlog',{model:s.model});require('../model-bindings.cjs').assertSame(s.modelBinding,current);}else await require('../agent-models.cjs').requireInstalledModel(s.model,require('../runtime.cjs').current(),s.modelDigest);}
  const saveProgress=async detail=>{currentProgress={...currentProgress,...detail,at:new Date().toISOString()};if(heartbeatError)throw heartbeatError;return ownership.write(db,owner,'progress=$4',[currentProgress]);};
  async function call(key,input,check=()=>{}){
   if(!require('./work-first-contracts.cjs').keys.includes(key))return callBatch(key,input,check);
   const result=await require('./adaptive-work.cjs').recover(key,input,part=>callBatch(key,part,key==='sliceStories'?value=>require('./work-first-v3.cjs').draftStories(part.work.map(w=>({...w,responsibilities:w.obligations.map(o=>o.responsibility),originIds:[w.id]})),value,r.id):key==='sliceDrafts'?value=>require('./work-first-v4.cjs').draftStories(part.work.map(w=>({...w,responsibilities:w.obligations.map(o=>o.responsibility),originIds:[w.id]})),value,r.id):key==='sliceCoverage'?value=>require('./work-first-v4.cjs').validateCoverage(part,value):key==='sliceQuality'?value=>require('./work-first-v3.cjs').qualityFindings(part,value):check),{
    onSplit:detail=>saveProgress({stage:'Reducing planning batch to fit the saved model budget',adaptiveBatch:detail})
   });
   check(result);return result;
  }
  async function callBatch(key,input,check=()=>{}){
   if(projectPrompts.enabled()&&!adapter)await projectPrompts.fresh(db,r);
  const cacheKey=hash(['planning-v2-broker-2',r.project,'context-builder-v1',...(key==='workDedup'?['merge-suggestions-v1']:[]),
   ...(['storyDependencies','storyCategories'].includes(key)?['directed-links-v2']:[]),
   s.promptConfigurations?.[key]||s.prompts[key],s.model,s.modelDigest,...(s.modelBinding?[require('../model-bindings.cjs').identity(s.modelBinding)]:[]),s.config,s.contractDigest||null,...(s.sharedGuidance?[s.sharedGuidance]:[]),...(s.reviewFeedback?[s.reviewFeedback]:[]),input]);
   const cached=(await db.query('SELECT output FROM pm_proposal.batches WHERE key=$1',[cacheKey])).rows[0];if(cached){try{if(key==='consolidate')require('./consolidation.cjs').combine(s.originalEpics,cached.output);check(cached.output);return cached.output;}catch{ /* Invalid semantic results must not be reused. */ }}
   return require('./content-correction.cjs').correct(s,async(attempt,correction)=>{
    await saveProgress({attempt:attempt+1,maxAttempts:s.config.attempts,model:s.model});const result=await infer({...s,projectId:r.project,runId:r.id,registerPromptCall:(key,context,configuration)=>projectPrompts.register(db,r,key,context,configuration)},key,input,adapter,correction);require('./fault-injection.cjs').checkpoint('mid-generation');if(key==='consolidate')require('./consolidation.cjs').combine(s.originalEpics,result);if(!require('./work-first-contracts.cjs').keys.includes(key))ensureReferences(result,allowed);check(result);if(projectPrompts.enabled()&&!adapter)await projectPrompts.fresh(db,r);await db.query('INSERT INTO pm_proposal.batches(key,output) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET output=excluded.output',[cacheKey,result]);return result;
   },attempt=>sleep(adapter?0:1000*2**attempt));
  }
  let output;
  if(r.stage==='consolidation'){
   let approvedScope,reviewBaseline=s.reviewBaseline;
   if(s.approvedScope&&!reviewBaseline){
    const prior=await run(db,s.approvedScope.id);
    if(prior.project!==r.project||prior.snapshot.foundationReset||
       prior.revision!==s.approvedScope.revision||prior.approval?.revision!==prior.revision)throw Error('STALE: approved scope changed');
    if(!s.reviewFeedback&&s.manifestId&&prior.snapshot.manifestId===s.manifestId&&
       hash(prior.snapshot.sharedGuidance||null)===hash(s.sharedGuidance||null))approvedScope=prior.output;
    else reviewBaseline=prior.output;
   }
   output=await require(s.scopeContractVersion===4?'./work-first-v4.cjs':s.scopeContractVersion===3?'./work-first-v3.cjs':s.scopeContractVersion===2?'./work-first.cjs':'./work-first-v1.cjs').build({project:p.name,namespace:r.id,initiatives:s.originalEpics,foundation:s.foundationItems||[],sections:s.sections,manifestId:s.manifestId,cap:s.config.sourceCap,attempts:s.config.attempts,call,progress:saveProgress,approvedScope});
   if(![2,3,4].includes(s.scopeContractVersion))output.groomingQuestions=[...new Set([...output.groomingQuestions,...(s.initiativeQuestions||[]).map(q=>q.issue)])];
   require('./approved-scope.cjs').reviewChanges(reviewBaseline,output);
   completed=output.masterStories.length;
  }else if(r.stage==='stories'&&(await run(db,r.parent)).output.pipeline==='work-first-v1'){
   const parent=await run(db,r.parent);
   output={pipeline:'work-first-v1',stories:parent.output.masterStories.filter(story=>story.parentId===s.epic.id),uncertainty:[]};
   completed=output.stories.length;
  }else if(r.stage==='stories'){
   throw Error('Restart planning from the initiative stage to build the master story plan.');
  }else if(s.approvedDevelopmentInitiatives){
   output={epics:s.approvedDevelopmentInitiatives,uncertainty:[]};
   completed=output.epics.length;
  }else{
   const extraction=require('./initiative-sources.cjs');
   const sourceIds=new Set(extraction.select(s.sources).map(source=>source.id));
   const groups=batches(s.sections.filter(section=>sourceIds.has(section.sourceId)),s.config.sourceCap),outputs=[];
   if(!groups.length)throw Error('No delivery documentation remains after excluding architecture catalogs');
   for(const group of groups){await saveProgress({stage:'Extracting global initiatives',completed,total:groups.length});outputs.push(await require('./adaptive-evidence.cjs').recover({project:p.name,sections:group.map(({sectionId,text})=>({sectionId,text}))},input=>call('epics',input),{onSplit:detail=>saveProgress({stage:'Splitting evidence to recover the model output limit',adaptiveBatch:detail})}));completed++;}
   output={epics:outputs.flatMap(value=>value.epics),uncertainty:outputs.flatMap(value=>value.uncertainty)};
  }
  const items=output.epics||output.stories;if(!items?.length&&!(r.stage==='stories'&&s.epic?.kind==='foundation')&&!(s.approvedDevelopmentInitiatives&&s.foundationItems.length))throw Error('Model produced no planning items');for(const item of items)if(!item.id)item.id=randomUUID();
  if(s.amendmentBase&&output.masterStories)output=require('./amendments.cjs').retain(s.amendmentBase,output);

  const refs=new Set(items.flatMap(x=>x.references.map(r=>r.sectionId)));output.warnings=output.stories?.length>40?['This Epic has more than 40 stories; review its scope.']:[];
  output.coverage={...(output.coverage||{}),unreferencedSections:s.sections.filter(x=>!refs.has(x.sectionId)).map(x=>x.sectionId),blocking:false};
  if(output.masterStories)require('./plan-review.cjs').validateCoverage(output);
  await fresh(db,r);if(heartbeatError)throw heartbeatError;
  if(r.snapshot.reviewFeedback?.revision===hash(output))throw Object.assign(Error('Requested changes produced the rejected content again; review unresolved feedback'),{code:'CORRECTION_ATTEMPTS_EXHAUSTED'});
  const revisionId=await ownership.revision(db,owner,output,r.snapshot);if(!revisionId)throw require('./workflow-contract.cjs').lost();
  await ownership.complete(db,owner,output,hash(output),{stage:'Ready for review',completed,total:completed,revisionId});return run(db,id);
 }catch(error){if(owner&&!['EXECUTION_SUPERSEDED','INJECTED_INTERRUPTION'].includes(error.code))await ownership.fail(db,owner,error).catch(fenceError=>{if(fenceError.code!=='EXECUTION_SUPERSEDED')throw fenceError;});throw error;}
 finally{clearInterval(timer);await db.query('SELECT pg_advisory_unlock(hashtext($1))',['run:'+id]);}
}
async function approve(db,id,revision,actor,acceptUncertainty,acknowledgeQualityFindings=false){const candidate=await run(db,id);if(candidate.stage==='consolidation'&&candidate.output?.pipeline==='work-first-v1')return require('./plan-review.cjs').approve(db,candidate,revision,actor,acknowledgeQualityFindings);if(candidate.stage==='stories')return require('./story-review.cjs').review(db,id,{action:'approve',revision,storyIds:candidate.output.stories.map(s=>s.id),acceptUncertainty},actor);await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[id]);const r=await run(db,id);await fresh(db,r);if(r.state!=='complete'||r.revision!==revision)throw Error('STALE: review the current completed revision');const uncertainties=[...(r.output.uncertainty||[]),...(r.output.epics||r.output.stories).flatMap(x=>x.uncertainty)];if(r.snapshot.pipeline!=='work-first-v1'&&uncertainties.some(x=>x.approvalRequired)&&!acceptUncertainty)throw Error('Explicit assumption approval required');const projectInfo=await project(db,r.project);const outlineRecords=projectInfo.content.planningAcceptanceTest?null:await require('./outline-records.cjs').recordApproval(db,r,actor,r.snapshot.pipeline==='work-first-v1'?false:acceptUncertainty);await db.query('UPDATE pm_proposal.runs SET approval=$2 WHERE id=$1',[id,{revision,...await require('./revision-records.cjs').record(db,r),actor,acceptUncertainty,outlineRecords,at:new Date().toISOString()}]);return run(db,id);}
async function edit(db,id,revision,output){const initial=await run(db,id);if(initial.output?.pipeline==='work-first-v1')throw Error('Request changes to the complete master plan before approving the revised plan.');await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['publish-project:'+initial.project]);if(initial.parent)await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[initial.parent]);await db.query('SELECT id FROM pm_proposal.runs WHERE id=$1 FOR UPDATE',[id]);let r=await run(db,id);await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',['publish-project:'+r.project]);r=await run(db,id);await fresh(db,r);if((await db.query('SELECT 1 FROM pm_proposal.receipts WHERE run=$1 LIMIT 1',[id])).rows.length)throw Error('Published plans require explicit reconciliation before editing');if(r.state!=='complete')throw Error('Select a completed plan');if(r.revision!==revision)throw Error('STALE: run changed');const key=r.stage==='stories'?'stories':'epics',schema=schemas[r.stage==='stories'?'storyOutput':'epicOutput'];validate(schema,{[key]:output[key].map(x=>r.stage==='stories'?Object.fromEntries(Object.entries(x).filter(([k])=>!['id','parentId'].includes(k))):require('./consolidation.cjs').epicFields(x)),uncertainty:output.uncertainty});if(r.stage==='consolidation'&&output[key].length!==r.output[key].length)throw Error('Preserve every consolidated group');if(r.stage==='consolidation'&&output[key].some(x=>JSON.stringify(x.memberEpics)!==JSON.stringify(r.output[key].find(e=>e.id===x.id)?.memberEpics)||JSON.stringify(x.memberIds)!==JSON.stringify(r.output[key].find(e=>e.id===x.id)?.memberIds)))throw Error('Original Epic membership is immutable; regenerate consolidation to change grouping');const oldIds=new Set(r.output[key].map(x=>x.id));if(output[key].some(x=>!oldIds.has(x.id))||new Set(output[key].map(x=>x.id)).size!==output[key].length)throw Error('Preserve unique local IDs');ensureReferences(output,new Set(r.snapshot.sections.map(x=>x.sectionId)));if(r.approval)await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[r.project,'planning','Invalidated delivery approval',{runId:id,previousRevision:r.revision,approval:r.approval,reason:'Plan scope changed'}]);await db.query('UPDATE pm_proposal.runs SET output=$2,revision=$3,approval=NULL WHERE id=$1',[id,output,hash(output)]);return run(db,id);}
async function startBootstrap(db,projectId,plan,manifest,adapter,feedback=null,outline){
 const approved=await require('../bootstrap/state.cjs').approved(db,projectId,'development-plan');
 if(approved?.id!==plan.id)throw Error('Review the current approved development plan before Epic planning.');
 const existing=(await db.query("SELECT * FROM pm_proposal.runs WHERE project=$1 AND snapshot->>'bootstrapPlanId'=$2 AND coalesce(snapshot->>'feedbackKey','')=$3 AND NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC LIMIT 1",[projectId,plan.id,feedback?hash(feedback):''])).rows[0];
 if(existing){
  await require('../bootstrap/publication.cjs').verifyDevelopmentPlan(db,projectId,plan,outline);
  return existing.state==='complete'?existing:require('./execute-or-join.cjs').executeOrJoin(db,existing.id,adapter);
 }
 const seed={bootstrapPlanId:plan.id,...(feedback?{feedbackKey:hash(feedback),reviewFeedback:feedback}:{}),foundationItems:plan.content.foundation,developmentItems:plan.content.features,manifestId:manifest.id,manifestHash:manifest.content_hash,selectedArchitecture:manifest.content?.patternBinding?.selectedProfileId||null};
 let proposal=await start(db,projectId,'epics',null,null,seed,outline);
 proposal=await require('./execute-or-join.cjs').executeOrJoin(db,proposal.id,adapter);
 return proposal;
}

module.exports={tokens,configuration,sections,batches,sourceSnapshot,run,project,fresh,freshSources,start,infer,execute,approve,edit,startBootstrap};

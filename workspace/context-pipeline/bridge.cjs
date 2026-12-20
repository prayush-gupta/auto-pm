'use strict';
let pool;
// Compatibility for saved callers: grooming always scans source documents.
const enabled=()=>false;
function configure(value){pool=value;}
async function documentSnapshots(context){
 const sources=(context.sources||[]).filter(s=>s.document_id);
 if(!pool||!sources.length)return new Map();
 const trackerProject=Number(context.story?._links?.project?.href?.split('/').pop());
 if(!Number.isSafeInteger(trackerProject))return new Map();
 const project=await require('../feature-tracker-scope.cjs').resolveOwner(pool,trackerProject,context.story?.id);
 if(!project)return new Map();
 const brief=require('../document-snapshot.cjs');
 const rows=(await pool.query(`SELECT b.content FROM pm_planning.bootstrap_artifacts b
 JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
 WHERE r.project_id=$1 AND a.stage='discovery' AND a.status='approved' AND b.logical_id=$2
 ORDER BY r.created_at DESC,a.attempt DESC LIMIT 1`,[project.id,brief.version])).rows;
 const value=rows[0]?.content;
 if(!value||value.collectionId!==project.content.outlineCollection?.id)return new Map();
 const result=new Map();
 for(const source of sources){const saved=value.documents.find(d=>brief.current(d,source));if(saved){brief.validate({items:saved.items});result.set(source.document_id,saved);}}
 return result;
}

function clean(value,urls=[]){if(typeof value==='string'){let text=value.replace(/\[S\d+(?:,\s*S\d+)*\]/g,'').replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\/doc\/[^)]+\)/g,'$1').replace(/https?:\/\/[^\s()]+\/doc\/[^\s)]+/g,'');for(const url of urls)text=text.split(url).join('');return text.replace(/\[([^\]]+)\]\(\s*\)/g,'$1');}if(Array.isArray(value))return value.map(v=>clean(v,urls));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,clean(v,urls)]));return value;}
async function prepare(context,options={}){
 if(!pool)throw Error('Context pipeline database is not configured');
 const trackerProject=Number(context.story._links.project.href.split('/').pop());
 const project=await require('../feature-tracker-scope.cjs').resolveOwner(pool,trackerProject,context.story.id);
 if(!project?.content.outlineCollection?.id)throw Error('Verified Feature and Outline collection binding required');
 const repo=require('./repository.cjs').create(pool,project.id),outline=options.outline||require('../planning-outline.cjs').outlineClient({featureId:project.id});
 const documents=new Map(context.sources.filter(s=>s.context_document).map(s=>[s.document_id,s.context_document]));
 const cachedOutline=async(action,body)=>action==='documents.info'&&documents.has(body.id)?structuredClone(documents.get(body.id)):outline(action,body);
 const service=require('./service.cjs').create({repo,outline:cachedOutline,collectionId:project.content.outlineCollection.id,documentSnapshots:options.documentSnapshots,...(options.infer&&options.model?{synthesize:async facts=>{
  return require('../grooming-synthesis.cjs').synthesize({facts:facts.map((f,i)=>({id:'F'+i,text:f.text,sourceIds:[],critical:require('../grooming-synthesis.cjs').protectedFact(f.text)})),model:options.model,identity:{project:project.id,collectionId:project.content.outlineCollection.id},infer:async request=>{service.metrics.modelCalls++;return options.infer(request);},checkAccess:options.checkAccess||(async()=>{}),checkpoints:options.checkpoints||require('../grooming-checkpoints.cjs').create()});
 }}:{})});
 const pageIds=[...new Set(context.sources.filter(s=>s.document_id).map(s=>s.document_id))];
 const decisions=[...(context.approvedArchitecture?[{state:'approved',version:context.approvedArchitecture.manifestHash,content:context.approvedArchitecture}]:[]),...(require('../grooming-packet.cjs').compact(context).approvedAnswers||[])];
 let epic=null;
 if(context.epic){
  const tracker=options.tracker||require('../planning-v2/publication.cjs').client({featureId:project.id});
  const observed=await require('./epic.cjs').create({repo,service,tracker,projectId:trackerProject}).observe(context.epic.id,options.nativePreview?{}:{decisions:decisions.filter(d=>d.version&&d.state==='approved')});
  if(!observed.accepted||observed.stale)throw Object.assign(Error('Epic needs accepted current synthesized context. Review its context replacement or confirm manual context.'),{status:409,code:'EPIC_CONTEXT_CHANGED'});
  epic=observed.accepted;
 }

 const version=await service.story({id:context.story.id,scope:context.subject+'\n'+context.description,answers:decisions,pageIds,epic});
 const input=clean(version.input,context.sources.map(s=>s.url).filter(Boolean));
 // Keep the exact agent input, including the allowed fields and dependency catalogue.
 const finalInput={...input,fields:context.fields,parameters:context.parameters||{},dependencyCandidates:context.dependencyCandidates,execution:context.execution};
 const retained=await repo.put('agent-input',String(context.story.id),{input:finalInput,storyInputVersion:version.id},[version.id]);
 documents.clear();
 return {...context,final_story_input:finalInput,story_input_version:version.id,agent_input_version:retained.id,context_pipeline:{service,repo},sources:context.sources};
}
async function retain(context,result){const r=await context.context_pipeline.service.review(context.story_input_version,{agentInputVersion:context.agent_input_version,result},{architectureHash:require('./page.cjs').hash(context.approvedArchitecture||null),answersHash:require('./page.cjs').hash(require('../grooming-packet.cjs').compact(context).approvedAnswers||[]),storyScopeHash:require('./page.cjs').hash([context.subject,context.description]),epic:context.epic?{id:context.epic.id,scopeHash:require('./page.cjs').hash([context.epic.subject,context.epic.description])}:null});return {...result,story_input_version:context.story_input_version,context_review_version:r.id,context_stale:r.stale};}
module.exports={enabled,configure,prepare,retain,clean,documentSnapshots};

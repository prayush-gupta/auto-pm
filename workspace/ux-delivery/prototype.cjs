'use strict';
const crypto=require('node:crypto');
const coverage=require('./coverage.cjs');
const design=require('./penpot-design.cjs');
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
function snapshot(p){
 const run=p.content.documentation,s=design.status(p);
 const criteria=coverage.requirements(run);
 const missing=s.kinds.filter(k=>!s.outputs[k]?.length);
 if(!s.key)missing.push('Specification');
 if(!criteria.length)missing.push('Approved criteria');
 const exports=new Set();
 for(const collections of [run.penpotOutputs,run.penpotHistory])
  for(const views of Object.values(collections||{}))
   for(const ref of Object.values(views).flat(2))exports.add(ref.bundleHash);
 const references=Object.values(p.content.uxDelivery?.bundles??{}).filter(b=>!exports.has(b.bundleHash)&&b.approved&&b.manifest.projectId===p.id&&!b.manifest.scope.storyIds.length)
  .map(b=>({revision:b.bundleHash,notes:b.manifest.notes})).sort((a,b)=>a.revision.localeCompare(b.revision));
 const views=Object.fromEntries(s.kinds.map(k=>[k,(s.outputs[k]||[]).map(f=>({revision:f.bundleHash,spec:f.spec}))]));
 const documents=Object.entries(run.approved||{}).filter(([key])=>key.startsWith('functional/')).sort(([a],[b])=>a.localeCompare(b));
 const pages=documents.map(([key,revision])=>({key,revision,body:run.artifacts[key]?.[revision-1]?.body}));
 if(pages.some(page=>!page.body||run.stale?.[page.key]))missing.push('Current approved documents');
 const input={feature:p.id,key:s.key,criteria,views,references,documents,pages,brief:run.artifacts?.['ux/package']?.at(-1)?.body};
 return {input,missing,revision:digest(JSON.stringify(input))};
}
function archived(run,id){
 return run.prototypeHistory?.findLast(e=>e.version===id)?.operation==='archive';
}
function history(p,{version,operation,expected},actor){
 const run=p.content.documentation,v=run?.prototypes?.find(x=>x.id===version);
 if(!v||!actor||p.content.archived||run.designJob?.state==='queued'||!['archive','restore'].includes(operation)||
    expected!==(run.prototypeHistory?.length||0)||archived(run,version)!==(operation==='restore')||digest(v.source)!==v.build)
  throw Error('Refresh prototype history before changing a version.');
 (run.prototypeHistory??=[]).push({version,operation,actor,at:Date.now(),build:v.build});
}
function status(p){
 const run=p.content.documentation;
 if(!run)return;
 const {revision,missing}=snapshot(p),versions=run.prototypes||[];
 const latest=versions.findLast(v=>!archived(run,v.id));
 return {revision,missing,stale:!!latest&&latest.revision!==revision,sequence:run.prototypeHistory?.length||0,versions:versions.map(({source,...meta})=>({...meta,archived:archived(run,meta.id),stale:meta.revision!==revision}))};
}
const {compile,simulate,schema,prompt,readScreens}=require('./simulation.cjs');
function validate(output){
 const string=v=>typeof v==='string'&&v.trim()&&v.length<=4096;
 if(!string(output?.title)||Array.isArray(output.state)||!output.state||typeof output.state!=='object'||!Array.isArray(output.sections)||!output.sections.length)throw Error('Invalid preview state');
 const labels=new Set();
 for(const s of output.sections){
  if(!string(s.heading)||!Array.isArray(s.controls)||!s.controls.length)throw Error('Invalid preview section');
  const options=s.controls.filter(c=>['choice','selected'].includes(c.role));
  if(options.length){
   if(options.length<2||options.filter(c=>c.role==='selected').length>1||labels.has(s.heading))throw Error('Invalid preview choice group');
   labels.add(s.heading);
  }
  for(const c of s.controls){
   if(!string(c.label)||!['summary','notice','field','number','date','time','tel','email','textarea','choice','selected','action','secondary'].includes(c.role)||typeof c.value!=='string')throw Error('Invalid preview control');
   if(!['notice','summary'].includes(c.role)){
    if(labels.has(c.label)||['reset','reload'].includes(c.label))throw Error('Ambiguous preview action');
    labels.add(c.label);
   }
  }
 }
 return output;
}
async function execute(p,version,input){
 if(!version.roles.includes(input.role)||!version.scenarios.includes(input.scenario)||typeof input.action!=='string')throw Error('Select a valid role and scenario.');
 if(digest(version.source)!==version.build)throw Error('Unexpected preview version.');
 const screens=readScreens(version.source);
 if(screens){
  const output=validate(simulate(input,screens));
  if(Buffer.byteLength(JSON.stringify(output))>131072)throw Error('Preview state too large.');
  return {engine:'ux-screens-v1',revision:version.build,output};
 }
 const cfg=require('../runtime.cjs').current();
 if(!cfg.runnerToken)throw Error('Configure Runner.');
 const request=()=>require('../http-client.cjs').fetch(cfg.runnerUrl+'/v1/prototypes/transition',{
  method:'POST',redirect:'error',headers:{Authorization:'Bearer '+cfg.runnerToken,'Content-Type':'application/json'},
  signal:require('../project-control.cjs').signal(AbortSignal.timeout(25000)),body:JSON.stringify({feature:p.id,revision:version.build,source:version.source,input})});
 // The sandbox is offline and stateless. Retry a failed transition before
 // writing the session, so a transient container failure cannot double-submit.
 let res=await request();
 if(res.status===422){
  await res.text();
  require('../project-control.cjs').check();
  res=await request();
 }
 if(!res.ok)throw Error('Runner could not execute this version.');
 const result=await res.json();
 if(result.revision!==version.build)throw Error('Unexpected preview version.');
 validate(result.output);
 return result;
}
// The caller authorizes access on every request. Never accept state from the browser.
async function preview(db,p,user,version,input,run=execute){
 const {role,scenario,action,fields={}}=input??{};
 if(!user||!p.id||!version.id||archived(p.content.documentation||{},version.id)||p.content.archived||!version.roles.includes(role)||!version.scenarios.includes(scenario)||
    typeof action!=='string'||!fields||Array.isArray(fields)||typeof fields!=='object'||Object.hasOwn(input,'state'))
  throw Error('Invalid preview request.');
 const key=digest(JSON.stringify([p.workspace_id,p.parent_project_id,p.id,user,version.id,version.build,role,scenario]));
 const saved=(await db.query('SELECT generation,output FROM pm_workspace.prototype_sessions WHERE scope=$1',[key])).rows[0];
 const present=({title,sections},generation)=>({title,generation,sections:sections.map(({heading,controls})=>({
  heading,controls:controls.map(({role,label,value})=>({role,label,value}))
 }))});
 if(action==='reload'&&saved)return present(saved.output,saved.generation);
 const initial=action==='reset'||action==='reload';
 if(!initial){
  if(!saved||saved.generation!==input.generation)throw Error('Preview changed. Reload before continuing.');
  const controls=saved.output.sections.flatMap(s=>s.controls);
  const editable=new Set(controls.filter(c=>['field','number','date','time','tel','email','textarea'].includes(c.role)).map(c=>c.label));
  for(const section of saved.output.sections){
   const options=section.controls.filter(c=>['choice','selected'].includes(c.role));
   if(!options.length)continue;
   editable.add(section.heading);
   if(Object.hasOwn(fields,section.heading)&&!options.some(c=>c.label===fields[section.heading]))throw Error('Use visible preview choices.');
  }
  if(!controls.some(c=>['action','secondary'].includes(c.role)&&c.label===action)||
     Object.entries(fields).some(([k,v])=>!editable.has(k)||typeof v!=='string'||v.length>8192))
   throw Error('Use visible preview controls.');
 }
 const result=await run(p,version,{role,scenario,action:initial?'reset':action,fields:initial?{}:fields,state:initial?{}:saved.output.state});
 if(!result.engine&&version.image&&version.image!==result.image)throw Error('Restore the original preview image.');
 const output=validate(result.output);
 const write=saved?
  await db.query('UPDATE pm_workspace.prototype_sessions SET output=$2,generation=generation+1 WHERE scope=$1 AND generation=$3 RETURNING generation',[key,output,saved.generation]):
  await db.query('INSERT INTO pm_workspace.prototype_sessions(scope,output) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING generation',[key,output]);
 if(!write.rowCount)throw Error('Preview changed. Reload before continuing.');
 return present(output,write.rows[0].generation);
}
async function step(p,job,save,deps={}){
 const run=p.content.documentation,{input,revision,missing}=snapshot(p);
 if(missing.length||revision!==job.prototype)throw Object.assign(Error('Design changed'),{uxHint:'Refresh the prototype inputs.'});
 const versions=run.prototypes??=[];
 if(versions.some(v=>v.id===job.id))return;
 const services=require('../services.cjs');
 if(!job.candidate){
  // Approved pages and every export remain in the revision. Send the writer
  // only the criteria and visual/interaction data needed for the simulation.
  const views=Object.fromEntries(['UI','Workflows','App flows'].map(kind=>[kind,input.views[kind].map(({spec})=>spec)]));
  const brief={criteria:input.criteria,views,references:input.references};
  const messages=[{role:'user',content:JSON.stringify({input:brief,feedback:job.feedback,correction:job.defect?.problem})}];
  let model;
  const plan=await (deps.chat?deps.chat(prompt,messages):services.usingProject(p,async()=>{
   const runtime=require('../runtime.cjs').current();
   const choice=require('../model-bindings.cjs').selected(p.content.settings,'writer',runtime.chatModel);
   if(!choice.model||choice.key_id||!services.hasModelBroker())throw Object.assign(Error('Local binding required'),{uxHint:'Configure the project writer with an installed local model and enable the model broker.'});
   const capacity=require('../profile-capacity.cjs');
   const cap=await capacity.resolve(choice,runtime);
   if(!cap.advertisedContextTokens)throw Error('Unable to verify the configured local model.');
   model={role:'writer',name:choice.model,context:cap.contextTokens,output:cap.outputTokens};
   const options={role:'writer',schema,localOnly:true,context:model.context,output:model.output,maxOutputTokens:model.output};
   return services.chat(prompt,messages,true,options);
  }));
  const result=compile(plan,views.UI);
  for(const screen of result.screens){
   const index=result.screens.filter(s=>s.role===screen.role).indexOf(screen);
   validate(simulate({role:screen.role,state:{index,forms:{},results:{},mode:'Normal'},action:'reload'},result.screens));
  }
  if(typeof result?.source!=='string'||Buffer.byteLength(result.source)>196608||![result.roles,result.scenarios].every(a=>Array.isArray(a)&&a.length&&a.length<=12&&new Set(a).size===a.length&&a.every(x=>typeof x==='string'&&x.trim()===x&&x.length&&x.length<=80)))throw Error('Invalid prototype package');
  const source=result.source;
  job.candidate={id:job.id,revision,model,documents:input.documents,designKey:input.key,source,build:digest(source),roles:result.roles,scenarios:result.scenarios,feedback:job.feedback};
  await save('Saved prototype candidate');
 }
 const version=job.candidate;
 if(version.revision!==revision||digest(version.source)!==version.build)throw Error('Invalid prototype checkpoint.');
 try{
  for(const role of version.roles)for(const scenario of version.scenarios){
   require('../project-control.cjs').check();
   const result=await (deps.execute||execute)(p,version,{role,scenario,action:'reset',state:{},fields:{}});
   validate(result.output);
   if(!result.engine&&version.image&&version.image!==result.image)throw Error('Runner image changed during startup.');
   if(result.engine)version.engine=result.engine;
   else version.image=result.image;
  }
 }catch(error){
  job.defect={problem:error.message,source:version.source};
  delete job.candidate;
  await save('Recorded prototype startup failure');
  throw Object.assign(error,{uxHint:'Preview failed to start. Review Runner availability and generated controls.'});
 }
 if(snapshot(p).revision!==revision||job.state!=='queued')throw Error('Prototype inputs changed.');
 versions.push({...version,createdAt:Date.now(),state:'unverified'});
 delete job.candidate;delete job.defect;delete job.failure;
}
module.exports={status,snapshot,step,execute,validate,schema,preview,history};

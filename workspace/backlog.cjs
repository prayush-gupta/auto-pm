const {legacyEpoch,legacyWrite}=require('./planning-modes.cjs');
const {usingProject,chat,embed,modelIdentity,similarity,clean}=require('./services.cjs');
const {save}=require('./journey.cjs');
const {gateway}=require('./services.cjs');
async function ensureOpenProject(db,p){
  await legacyEpoch(db,p);
  const c=p.content;
  if(p.parent_project_id){
    const parent=await require('./feature-tracker-scope.cjs').parentBinding(db,p.id);
    if(!parent||parent.projectId!==p.parent_project_id)throw Error('Feature tracker binding unavailable');
    if(c.openProject&&Number(c.openProject.id)!==parent.trackerProjectId)throw Error('Feature tracker binding changed. Reload before publishing.');
    if(!c.openProject){c.openProject={id:parent.trackerProjectId};await save(db,p,'openproject','Linked Feature tracker',c.openProject);}
    return parent.trackerProjectId;
  }
  if(c.openProject)return c.openProject.id;
  // Keep an interrupted legacy publication in the project where its items already exist.
  if(Object.keys(c.items||{}).length)throw Error('Bind an explicit tracker destination before resuming publication');
  const slug=p.name.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g,'')
    .replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,24).replace(/-$/,'');
  const identifier=(slug||'project')+'-'+p.id.replace(/-/g,'');
  const payload={name:p.name,identifier};
  const r=await legacyWrite(db,p,'tracker_project','project',payload,()=>gateway('ensure_project',payload));
  if(!Number.isSafeInteger(r.id)||r.id<1||r.identifier!==identifier)
    throw Error('OpenProject did not confirm the new project.');
  c.openProject={id:r.id,identifier};
  await save(db,p,'openproject','Linked OpenProject project',c.openProject);
  return r.id;
}
async function plan(db,p){
  return usingProject(p,()=>planInner(db,p));
}
async function planInner(db,p){
  const c=p.content;
  if(p.state!=='planning')throw Error('Approve documentation first.');
  if(c.documentation){
    if(c.documentation.status!=='approved')throw Error('Approve G4 before planning publication.');
    const {trackerPlan}=require('./documentation-export.cjs');
    c.trackerPreview=trackerPlan(p).actions;
    p.state='publishing';
    await save(db,p,'agent','Prepared approved G4 backlog',{count:c.trackerPreview.length});
    return;
  }
  const sections=c.approved.flatMap(doc=>(doc.text.match(/[\s\S]{1,9000}/g)||[]).map((text,i)=>({id:doc.id,ref:doc.id+'#'+(i+1),title:doc.title,text})));
  c.parts=c.parts||{};
  for(const section of sections){
    if(c.parts[section.ref])continue;
    let trouble='';
    for(let attempt=0;attempt<3;attempt++){
      const response=await chat('You are the backlog planning agent. Decide the epic grouping and the number of developer stories. Decompose the approved requirements into independent vertical changes. One story must deliver ONE observable outcome a developer can implement and test within one context window. Separate independent capabilities and avoid umbrella stories. A small requirement can need just one story. Skip informational or already-covered requirements. Do not invent requirements. Give concise implementation boundaries, explicit exclusions, testable acceptance criteria and a short estimate of affected areas. Return JSON {stories:[{epic,title,outcome,scope,excluded,criteria:[string],areas:[string],single_context:boolean}]}. The supplied scope budget is a ceiling for the story description in characters. Split any too-large story. '+trouble,[{role:'user',content:JSON.stringify({project:p.name,section,already_covered:Object.values(c.parts).flat().map(s=>s.title),scope_budget:c.settings.storyBudget})}],true,{role:'backlog',promptKey:'backlog.decompose'});
      try{
        if(!Array.isArray(response.stories))throw Error('Missing stories');
        const stories=response.stories.map(s=>{
          for(const k of ['epic','title','outcome','scope','excluded'])clean(s[k],k,k==='title'||k==='epic'?180:4000);
          if(!s.single_context||!Array.isArray(s.criteria)||!s.criteria.length||!Array.isArray(s.areas)||!s.areas.length||s.areas.length>4)throw Error('Split stories with multiple broad implementation areas');
          for(const x of [...s.criteria,...s.areas])clean(x,'criterion or area',650);
          if(JSON.stringify(s).length>c.settings.storyBudget)throw Error('Story exceeds its context budget');
          return {...s,source:section.id,ref:section.ref};
        });
        c.parts[section.ref]=stories;break;
      }catch(e){trouble=e.message;if(attempt===2)throw e;}
    }
    await save(db,p,'ollama','Planned source section',{section:section.ref,count:c.parts[section.ref].length});
  }
  const stories=Object.values(c.parts).flat();
  if(!stories.length)throw Error('The approved documents contain no actionable requirements.');
  const vectors=[];
  for(let i=0;i<stories.length;i+=16)vectors.push(...await embed(stories.slice(i,i+16).map(s=>[s.title,s.outcome,...s.criteria].join(' ').toLowerCase().replace(/\s+/g,' ').trim())));
  const flagged=[];
  for(let i=0;i<stories.length;i++)for(let j=0;j<i;j++){
    const score=similarity(vectors[i],vectors[j]);
    if(score>=0.85 || (score>=0.75&&stories[i].ref===stories[j].ref))flagged.push({first:stories[j].title,second:stories[i].title,score});
  }
  c.structure={epics:[...new Set(stories.map(s=>s.epic))].map((title,i)=>({key:'E'+(i+1),title,stories:stories.filter(s=>s.epic===title).map((s,j)=>({...s,key:'E'+(i+1)+'S'+(j+1)}))}))};
  c.check={model:await modelIdentity(),flagged};
  p.state=flagged.length?'structure_review':'publishing';
  await save(db,p,'agent',flagged.length?'Requested human review of overlapping stories':'Validated delegated structure',{epics:c.structure.epics.length,stories:stories.length,...c.check});
}
async function publish(db,p){
  if(p.state!=='publishing')throw Error('Structure approval required.');
  if(p.content.documentation){
    await require('./documentation-export.cjs').push(db,p);
    p.state='published';
    await save(db,p,'system','Completed G4 backlog publication');
    return;
  }
  const project_id=await ensureOpenProject(db,p);
  const c=p.content;c.items=c.items||{};
  async function create(item,type,parent,body){
    if(c.items[item.key])return c.items[item.key].id;
    const subject=item.title+' [APM-'+p.id.slice(0,8)+'-'+item.key+']';
    const payload={project_id,type_id:type,subject,description:body,parent_id:parent};
    const r=await legacyWrite(db,p,type===5?'tracker_epic':'tracker_story',item.key,payload,()=>gateway('create',payload));
    if(!Number.isInteger(r.id))throw Error('OpenProject did not confirm '+subject);
    const acceptance_criteria=Array.isArray(item.criteria)?item.criteria.map((text,i)=>({id:'AC-'+String(i+1),text:String(text)})):undefined;
    c.items[item.key]={id:r.id,title:item.title,type,parent,revision:item.key,...(acceptance_criteria?{acceptance_criteria}:{})};
    await save(db,p,'openproject','Published work package',{key:item.key,id:r.id,parent});return r.id;
  }
  for(const epic of c.structure.epics){
    const parent=await create(epic,5,null,'Approved documentation for '+p.name+'\n\n'+[...new Set(epic.stories.map(s=>s.source))].map(id=>require('./public-origins.cjs').resource('outline','/doc/'+id)||id).join('\n'));
    for(const story of epic.stories){
      const source=c.approved.find(d=>d.id===story.source);
      const body=[story.outcome,'## Scope',story.scope,'## Outside this story',story.excluded,'## Acceptance criteria',story.criteria.map(x=>'- [ ] '+x).join('\n'),'## Implementation areas',story.areas.join(', '),'## Approved source',source.title+' · revision '+source.revision+'\n'+(require('./public-origins.cjs').resource('outline',source.url)||source.id)].join('\n\n');
      await create(story,6,parent,body);
    }
  }
  p.state='published';await save(db,p,'system','Completed backlog publication');
}
module.exports={plan,publish,ensureOpenProject};

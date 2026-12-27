'use strict';
window.mountAuditReview=function(root,request,feature,questions,decisions){
 let mode='reconciliation',timer,serial=0;
 function tag(parent,name,value,cls){
  const e=document.createElement(name);
  if(value!=null)e.textContent=value;
  if(cls)e.className=cls;
  parent.append(e);return e;
 }
 function button(parent,text,action){
  const b=tag(parent,'button',text);b.type='button';b.onclick=action;return b;
 }
 root.classList.add('auditReview');
 tag(root,'small',feature);
 const tabs=tag(root,'nav'),heading=tag(root,'h3'),summary=tag(root,'div'),error=tag(root,'p'),controls=tag(root,'div'),queue=tag(root,'div');
 error.setAttribute('role','alert');
 const labels={reconciliation:'Reconciliation',improvement:'Improvement Review'};
 for(const [id,label] of Object.entries(labels))button(tabs,label,()=>{mode=id;load();});
 async function load(action='status',data={}){
  clearTimeout(timer);const id=++serial;error.textContent='';
  [...tabs.children].forEach((b,i)=>b.setAttribute('aria-pressed',String(Object.keys(labels)[i]===mode)));
  heading.textContent=mode==='reconciliation'?'Check project alignment':'Find opportunities to improve';queue.replaceChildren();summary.textContent='Loading review…';controls.replaceChildren();
  try{
   const s=await request({mode,action,...data});if(id!==serial)return;
   render(s);
   if(s.status!=='running')void decisions?.refresh();
   if(s.status==='running')timer=setTimeout(()=>{if(root.isConnected)load();},3000);
  }catch(e){if(id===serial){summary.replaceChildren();error.textContent=e.message;button(summary,'Refresh',()=>load());}}
 }
 function render(s){
  const ideas=mode==='improvement',active=s.findings.filter(f=>!['ignored','deferred'].includes(f.status));
  summary.replaceChildren();
  if(s.status==='idle')tag(summary,'p',ideas?'Look for repeated work and opportunities to simplify implementation.':'Compare requirements, stories, code and QA evidence to find gaps and conflicting decisions.');
  else tag(summary,'p',[s.status,s.pass&&s.pass+' · '+s.cursor,s.reason,s.last&&'Last completed '+new Date(s.last).toLocaleString(),s.weekly&&'Weekly'].filter(Boolean).join('   /   '));
  const stats=tag(summary,'div',null,'auditStats');
  const counts={'Examined':s.examined,'Unchecked':s.total==null||['acquire','extract','match'].includes(s.pass)?'—':s.total-s.examined,
   ...(ideas?{'Open suggestions':active.length}:{Confirmed:active.filter(f=>f.confirmed).length,Unverified:active.filter(f=>!f.confirmed).length,Resolved:s.resolved.length}),
   'Changed':active.filter(f=>f.changed).length,'Features':new Set(active.flatMap(f=>f.features)).size};
  if(s.status!=='idle')for(const [name,value] of Object.entries(counts)){const box=tag(stats,'div');tag(box,'strong',value);tag(box,'span',name);}
  if(s.pending?.length)tag(summary,'p',s.pending.length+' candidates awaiting verification. See coverage for details.');
  for(const note of s.limitations||[])tag(summary,'p',note,'auditNotice');
  if(s.limits)tag(summary,'p',s.limits.model+' · '+s.limits.seconds+' seconds · '+s.calls+' / '+s.limits.calls+' calls · '+s.reused+' cached results');
  if(s.status==='running')button(summary,'Cancel audit',()=>load('cancel'));
  else if(['partial','cancelled'].includes(s.status))button(summary,'Continue from checkpoint',()=>load('resume'));
  if(['partial','cancelled'].includes(s.status))button(summary,'Archive partial audit',()=>load('archive'));
  if(s.watch)tag(summary,'p','Watching changes for '+s.scope.filter);
  if(s.weekly||s.watch)button(summary,'Stop scheduled runs',()=>load('unschedule'));
  const form=tag(controls,'form',null,'auditRun');
  const bar=tag(form,'div',null,'auditBar');
  const scope=tag(tag(bar,'label','Scope'),'select');
  tag(scope,'option','This Feature').value='feature';
  tag(scope,'option','All active Features').value='project';
  scope.value=s.scope?.features.length>1?'project':'feature';
  const analysis=tag(bar,'label','Analysis'),model=tag(analysis,'select');
  tag(model,'option','Rules only').value='rules';
  if(s.model)tag(model,'option',s.model).value=s.model;
  model.value=s.limits?.model===s.model&&s.model?s.model:'rules';
  tag(bar,'button',ideas?'Review improvements':'Run reconciliation').disabled=!['idle','completed'].includes(s.status);
  const advanced=tag(form,'details');
  tag(advanced,'summary','Target, schedule and limits');
  const options=tag(advanced,'div',null,'auditOptions');
  function field(label,type,value){
   const l=tag(options,'label',label),i=tag(l,'input');i.type=type;i.value=value;return i;
  }
  const filter=field('Source, Epic or component','text',s.scope?.filter||'');
  filter.placeholder='All sources';
  const seconds=field('Time limit (seconds)','number',s.limits?.seconds||120),calls=field('Model call limit','number',s.limits?.calls??20);
  model.onchange=()=>calls.parentElement.hidden=model.value==='rules';
  model.onchange();
  const watch=field('Watch target for changes','checkbox','');watch.checked=s.watch;
  const weekly=field('Weekly','checkbox','');weekly.checked=s.weekly;
  advanced.open=!!(filter.value||watch.checked||weekly.checked);
  form.onsubmit=e=>{e.preventDefault();load('start',{key:crypto.randomUUID(),watch:watch.checked,projectWide:scope.value==='project',filter:filter.value,seconds:+seconds.value,calls:+calls.value,model:model.value,weekly:weekly.checked});};
  if(s.status==='idle')return;
  const drawer=tag(queue,'details');drawer.hidden=!s.findings.length;
  tag(drawer,'summary','Filter findings ('+s.findings.length+')');
  const tools=tag(drawer,'div',null,'auditTools'),list=tag(queue,'div');
  const filters={};
  const properties={Category:f=>[f.category],Severity:f=>[f.severity],Confidence:f=>[f.confidence],Status:f=>[f.status||'open'],Feature:f=>f.features,Component:f=>f.components,Source:f=>f.evidence.map(e=>e.id)};
  for(const [name,get] of Object.entries(properties)){
   const select=tag(tools,'select');select.setAttribute('aria-label',name);tag(select,'option','All · '+name).value='';
   for(const v of new Set(s.findings.flatMap(get)))tag(select,'option',String(v).replaceAll('_',' ')).value=v;
   filters[name]=select;select.onchange=draw;
  }
  function draw(limit=30){
   if(typeof limit!=='number')limit=30;
   list.replaceChildren();
   for(const f of s.findings){
    if(Object.entries(filters).some(([n,e])=>e.value?!properties[n](f).includes(e.value):n==='Status'&&f.status==='ignored'))continue;
    if(list.children.length>=limit){button(list,'Show more',()=>draw(limit+30));break;}
    const card=tag(list,'article');
    card.dataset.reviewId=f.id;card.dataset.reviewRevision=f.revision;
    tag(card,'small',[f.severity,f.confidence,f.features.length+(f.features.length===1?' Feature':' Features'),f.status,f.changed&&'Evidence changed'].filter(Boolean).join(' · '));
    tag(card,'h4',f.category.replaceAll('_',' '));
    tag(card,'p',f.expected.join(' · ')+' — '+f.reason);
    tag(card,'p',f.action);
    if(f.benefit)tag(card,'p','Benefit · '+f.benefit+' / Trade-off · '+f.risk+' / Alternative · '+f.alternative);
    const details=tag(card,'details');tag(details,'summary','Evidence and history ('+f.evidence.length+')');
    tag(details,'pre',JSON.stringify({revision:f.revision,evidence:f.evidence,history:s.events.filter(e=>e.id===f.id)},null,2));
    const proposed=s.events.some(e=>e.action==='promote'&&e.id===f.id&&e.revision===f.revision);
    if(f.link&&!proposed)tag(card,'p','Linked work · '+f.link);
    if(questions&&!ideas&&!f.confirmed)button(card,'Review questions',()=>{const host=tag(card,'section');questions(host);});
    const research=document.getElementById('contextResearch');
    if(research&&!research.hidden&&!research.disabled)button(card,'Open research',()=>research.click());
    if(s.status!=='completed')continue;
    for(const [action,label] of Object.entries({...(!proposed?{promote:'Request a fix'}:{}),link:'Link work',defer:'Defer',...(f.status==='open'?{ignore:'Ignore'}:{restore:'Restore'})})){
     button(card,label,()=>{
      const reason=['ignore','link'].includes(action)?prompt(action==='ignore'?'Reason for ignoring':'Existing work reference'):'';
      if(reason!==null)load(action,{id:f.id,revision:f.revision,reason});
     });
    }
   }
   decisions?.place();
   if(!list.children.length)tag(list,'p',s.findings.length?'No findings match these filters.':s.status==='completed'?'No findings in the evidence examined.':'No findings yet.');
  }
  draw();
  const graph=tag(queue,'details');tag(graph,'summary','Coverage, traceability and checkpoints');
  const search=tag(graph,'input');search.placeholder='Find a source or finding';search.setAttribute('aria-label','Trace search');
  const nav=tag(graph,'div'),links=tag(graph,'div');
  function follow(id){
   nav.replaceChildren();tag(nav,'strong',id);
   for(const e of s.graph.edges.filter(e=>[e.from,e.to].includes(id))){
    const next=e.from===id?e.to:e.from;
    button(nav,(e.confirmed?'Explicit':'Inferred')+' · '+next,()=>follow(next));
   }
  }
  function browse(){
   links.replaceChildren();
   const query=search.value.toLowerCase();
   for(const n of (s.graph?.nodes||[]).filter(n=>(n.title+' '+n.id).toLowerCase().includes(query)).slice(0,30))button(links,n.title,()=>follow(n.id));
  }
  search.oninput=browse;browse();
  tag(graph,'pre',JSON.stringify({requirements:s.results,pending:s.pending,checkpoints:s.checkpoints},null,2));
 }
 load();
};

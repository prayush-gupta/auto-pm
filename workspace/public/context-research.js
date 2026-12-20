'use strict';
window.installContextResearch=function({api,scope,notify}){
 const launch=document.getElementById('contextResearch');
 if(!launch)return;
 const drawer=document.createElement('dialog');
 drawer.className='researchDrawer';
 drawer.setAttribute('aria-label','Deep Research');
 document.body.append(drawer);
 const node=(tag,text,parent=drawer)=>{
  const n=document.createElement(tag);if(text!=null)n.textContent=text;parent.append(n);return n;
 };
 let base,data,selected,jobId,highlight='',lastTarget,serial=0;
 let generation=0;
 const running=new Map(),drafts=new Map(),pending=new Map();
 function clearSession(){
  generation++;serial++;drawer.close();drawer.replaceChildren();data=null;highlight='';lastTarget=null;
  drafts.clear();running.clear();
  for(const timer of pending.values())clearTimeout(timer);
  pending.clear();
 }
 window.addEventListener('autopm-session-changed',clearSession);
 document.getElementById('logout')?.addEventListener('click',clearSession);
 const current=()=>scope()?.base;
 function update(){
  launch.hidden=!current();
  const count=new Set([...running.keys(),...pending.keys()]).size;
  launch.textContent=count?'Research running ('+count+')':'Deep Research';
 }
 document.addEventListener('pointerdown',e=>{
  if(!drawer.contains(e.target)&&!launch.contains(e.target))lastTarget=e.target;
 },true);
 launch.onpointerdown=()=>{
  const field=document.activeElement;
  highlight=(field?.matches('textarea,input[type=text]')?field.value.slice(field.selectionStart,field.selectionEnd):window.getSelection()?.toString()||'').trim().slice(0,400);
 };
 window.addEventListener('hashchange',()=>{serial++;drawer.close();lastTarget=null;highlight='';update();});
 const button=(label,action,parent=drawer)=>{
  const b=node('button',label,parent);b.type='button';
  b.onclick=async()=>{b.disabled=true;try{await action();}catch(e){notice(e.message);}finally{b.disabled=false;}};
  return b;
 };
 function notice(message){
  const status=drawer.querySelector('[role=status]');if(status)status.textContent=message;
 }
 const field=(label,value,tag='textarea')=>{
  const group=node('label',label),input=node(tag,null,group);
  input.setAttribute('aria-label',label);if(value)input.value=value;return input;
 };
 function head(title){
  drawer.replaceChildren();drawer.scrollTop=0;
  const row=node('header');node('h2',title,row);
  const close=button('×',()=>drawer.close(),row);close.className='rdClose';close.setAttribute('aria-label','Close');
  node('p','').setAttribute('role','status');
 }
 async function refresh(question){
  const token=++serial,endpoint=base;
  const response=await api(endpoint);
  if(token!==serial||!drawer.open||endpoint!==current())return;
  if(question){
   const origin=response.origins.find(o=>o.key===selected);
   if(!origin||origin.questionRevision!==question.revision||JSON.stringify(origin.scope)!==JSON.stringify(question.scope))
    return notice('Question changed or unavailable. Refresh Execution before starting research.');
  }
  data=response;
  for(const job of data.jobs)if(data.rights.research&&job.status==='pending')watch(endpoint,job);
  if(jobId)detail();else home();
 }
 function watch(endpoint,job){
  const key=endpoint+'/'+job.id;
  clearTimeout(pending.get(key));pending.delete(key);
  if(job.status==='pending'&&job.version){
   pending.set(key,setTimeout(async()=>{
    if(!pending.has(key))return;
    if(running.has(key)){pending.delete(key);update();return;}
    try{
     const state=await api(endpoint);
     const result=state.jobs.find(item=>item.id===job.id);
     if(!result){pending.delete(key);return;}
     if(!pending.has(key))return;
     watch(endpoint,result);
     if(endpoint===current()&&drawer.open&&jobId===job.id)await refresh();
     else if(result.status!=='pending')notify('Managed research updated. Open its history to review the result.');
    }catch{
     pending.delete(key);update();notify('Check managed research progress in its history.');
    }
   },30000));
  }
  update();
 }
 function infer(){
  const question=document.querySelector('[data-question][aria-pressed=true]')?.dataset.question;
  const path=location.hash.toLowerCase();
  const target=lastTarget?.closest('[data-question],[data-story-id],[data-story-key],[data-select-story],[data-key],[data-artifact],[data-story]');
  const d=target?.dataset||{};
  return data.origins.find(o=>o.question&&o.question===(d.question||question))||
   data.origins.find(o=>o.item&&String(o.item)===String(d.storyKey||d.selectStory||d.storyId||d.story))||
   data.origins.find(o=>o.artifact&&[d.key,d.artifact].includes(o.artifact))||
   data.origins.find(o=>o.key==='intake'&&path.includes('/chat'))||
   data.origins.find(o=>o.kind==='general')||data.origins[0];
 }
 const scopeName=()=>base.startsWith('projects/')?'project':'feature';
 const stateLabel=job=>({review:'Ready for review',paused:'Paused',interrupted:'Interrupted',pending:'In progress',complete:'Report ready',submitting:'Submitting',uncertain:'Submission unconfirmed'}[job.status]||job.status);
 const active=j=>['review','paused','interrupted','pending','submitting'].includes(j.status);
 const group=o=>o.kind==='general'?'General':o.kind==='blocker'?'Blocking question':o.kind==='qa'?'QA':o.kind[0].toUpperCase()+o.kind.slice(1);
 function jobRow(j,parent=drawer){
  const row=button('',()=>{selected=j.origin.key;jobId=j.id;detail();},parent);
  row.className='researchEntry';row.disabled=j.status==='unavailable';
  node('small',[running.has(base+'/'+j.id)?'Running':stateLabel(j),j.origin?.label,j.linked&&'Linked',j.stale&&'Source changed'].filter(Boolean).join('  ·  '),row);
  node('strong',j.objective,row);
  const busy=running.has(base+'/'+j.id);
  const resume=!busy&&data.rights.research&&['paused','interrupted'].includes(j.status);
  if(!row.disabled)node('b',busy?'View progress →':resume?'Resume plan →':j.status==='complete'?'Read report →':j.status==='review'?'Review search →':'View status →',row);
  if(j.started)node('time',new Date(j.started).toLocaleDateString(),row);
  if(resume)row.onclick=async()=>{
   row.disabled=true;jobId=j.id;selected=j.origin.key;
   if(!await send({action:'resume',id:j.id,version:j.version})){row.disabled=false;jobId=null;}
  };
 }
 function showHistory(){
  serial++;jobId=null;head('Research history');
  if(data.rights.research)button('← New research',()=>home()).className='rdText';
  if(!data.jobs.length)return node('p','No saved plans or reports for this '+scopeName()+' yet.');
  const search=field('Find a plan or report','','input');search.type='search';search.placeholder='Search by question or focus area';
  const rows=node('div');
  search.oninput=()=>{
   rows.replaceChildren();
   const matches=data.jobs.filter(j=>(j.objective+' '+j.origin.label).toLowerCase().includes(search.value.trim().toLowerCase()));
   for(const [title,filter] of [['In progress',active],['Reports',j=>j.status==='complete'],['Other investigations',j=>!active(j)&&j.status!=='complete']]){
    const jobs=matches.filter(filter);
    if(!jobs.length)continue;
    node('h3',title,rows);
    for(const j of jobs)jobRow(j,rows);
   }
   if(!matches.length)node('p','No matching research.',rows);
  };
  search.oninput();
 }
 function home(){
  if(!data.rights.research)return showHistory();
  serial++;jobId=null;head('Deep Research');
  const history=button('History ('+data.jobs.length+')',showHistory,drawer.querySelector('header'));
  history.className='rdText';
  history.parentElement.querySelector('.rdClose').before(history);
  selected=data.origins.find(o=>o.key===selected)?.key||infer()?.key;
  if(!selected)return notice('No available context.');
  const o=data.origins.find(o=>o.key===selected);
  const related=data.jobs.filter(j=>j.origin.key===selected);
  const currentJob=related.find(active)||data.jobs.find(active);
  if(currentJob){
   node('h3','Continue research');
   jobRow(currentJob);
  }
  node('h3',currentJob?'New question':'What do you want to find out?');
  const focus=node('div');focus.className='rdFocus';
  const title=node('div',null,focus);
  node('small','Focus  ·  '+group(o),title);node('strong',o.kind==='general'?'Across this '+scopeName():o.label,title);
  const change=button('Change',()=>{picker.hidden=!picker.hidden;change.setAttribute('aria-expanded',String(!picker.hidden));if(!picker.hidden)find.focus();},focus);
  change.className='rdText';change.setAttribute('aria-expanded','false');
  const picker=node('div');picker.hidden=true;picker.className='rdPicker';
  const find=node('input',null,picker);find.type='search';find.placeholder='Find a document, story or question';find.setAttribute('aria-label','Find focus area');
  const choices=node('div',null,picker);
  find.oninput=()=>{
   choices.replaceChildren();
   for(const item of data.origins.filter(x=>(group(x)+' '+x.label).toLowerCase().includes(find.value.trim().toLowerCase()))){
    const pick=button('',()=>{selected=item.key;home();},choices);
    node('small',group(item),pick);node('span',item.label,pick);
    if(item.key===selected)pick.setAttribute('aria-current','true');
   }
   if(!choices.childElementCount)node('p','No matching items.',choices);
  };
  change.addEventListener('click',()=>{if(!picker.hidden)find.oninput();});
  const draftKey=base+'|'+selected+(o.kind==='blocker'?'|'+o.revision:'');
  const draft=drafts.get(draftKey)||{objective:'',instructions:highlight,keys:o.kind==='general'?[]:[o.key]};
  const composer=node('div');composer.className='rdComposer';
  const objective=node('textarea',null,composer);objective.setAttribute('aria-label','Research question');
  objective.maxLength=180;objective.value=draft.objective;
  objective.placeholder=o.kind==='blocker'?'Which options could resolve this question, and what are the trade-offs?':'Ask a question, e.g. Which approach works best and why?';
  const tools=node('div',null,composer);
  button('Use example',()=>{objective.value=o.suggestion;objective.dispatchEvent(new Event('input'));objective.focus();},tools).className='rdText';
  const counter=node('span','',tools);
  const contexts=node('details');const contextLabel=node('summary','',contexts);
  node('p','Up to four excerpts inform local analysis. Only the query you review goes to the search provider.',contexts);
  const instructions=field('Private notes for local analysis',draft.instructions);contexts.append(instructions.parentElement);instructions.maxLength=400;
  contexts.open=!!draft.instructions;
  const boxes=[];
  const docs=node('div',null,contexts);docs.className='rdDocs';
  for(const entry of [o,...data.origins.filter(x=>x.key!==selected)].filter(x=>x.kind!=='general')){
   const item=node('div',null,docs);
   const label=node('label',null,item),box=node('input',null,label);box.type='checkbox';box.value=entry.key;
   box.checked=draft.keys.includes(entry.key);
   label.append(entry.label);boxes.push(box);
   const preview=node('details',null,item);node('summary','Preview excerpt',preview);node('p',entry.text,preview);
   if(entry.kind==='blocker')node('p','Question revision '+entry.questionRevision+' · '+JSON.stringify(entry.scope),preview);
  }
  const settings=node('details'),providerLabel=node('summary','',settings);
  const provider=field('Search provider',null,'select'),policy=data.policy;
  const allowed=policy.available.split(',');
  if(allowed.includes('local'))provider.add(new Option('Local model with DDGS and DeGoog','local'));
  for(const c of data.connections.filter(c=>allowed.includes(c.providerId)))provider.add(new Option(c.label+' / '+c.providerId,c.connectionId));
  const configured=policy.provider==='local'?'local':data.connections.find(c=>c.providerId===policy.provider)?.connectionId;
  if(configured)provider.value=configured;
  else if(provider.value!=='local')provider.selectedIndex=-1;
  if(draft.connection)provider.value=draft.connection;
  settings.append(provider.parentElement);
  settings.open=!provider.value;
  node('p',policy.minutes+' minutes · '+policy.searches+' searches · '+policy.iterations+' rounds · '+policy.modelCalls+' model calls',settings);
  node('p','Spending limits in USD: $'+policy.investigation/1000+' per investigation, $'+policy.daily/1000+' daily, $'+policy.monthly/1000+' monthly.',settings);
  const sync=()=>{
   const keys=boxes.filter(b=>b.checked).map(b=>b.value);
   for(const box of boxes)box.disabled=keys.length>=4&&!box.checked;
   contextLabel.textContent='Local context · '+(keys.includes(o.key)?'Focus included'+(keys.length>1?' + '+(keys.length-1):''):keys.length+' selected')+(instructions.value?' · Notes':'');
   providerLabel.textContent='Search settings · '+(provider.value==='local'?'Local model':provider.selectedOptions[0]?.text||'Choose provider');
   counter.textContent=objective.value.length+' / 180';
   tools.firstChild.hidden=!!objective.value;
   return keys;
  };
  sync();
  const keep=()=>{
   Object.assign(draft,{objective:objective.value,instructions:instructions.value,keys:sync(),connection:provider.value});drafts.set(draftKey,draft);
  };
  for(const n of [objective,instructions,provider,...boxes])n.oninput=keep;
  const destination=node('div');destination.className='rdDestination';
  node('strong','Where to find your plan and report',destination);
  node('span','This '+scopeName()+' → Deep Research → History',destination);
  node('p','Choose Resume plan to continue paused work. '+(o.editable?'You can propose a change after reviewing the report.':'Your work stays unchanged.'),destination);
  const previewSearch=button('Save plan & preview search →',async()=>{
   keep();
   if(!objective.value.trim()){objective.focus();return notice('Enter a question or use the example.');}
   if(!provider.value){settings.open=true;provider.focus();return notice('Choose an available search provider.');}
   const payload={action:'plan',origin:selected,...(o.kind==='blocker'?{originRevision:o.revision}:{}),selected:draft.keys,mode:'deep',objective:draft.objective,instructions:draft.instructions,
    provider:data.connections.find(c=>c.connectionId===provider.value)?.providerId||'local',connectionId:provider.value,parent:draft.parent};
   if(await send(payload))drafts.delete(draftKey);
  });
  previewSearch.className='primary';
  const hint=node('p','No search runs until you confirm the public query.');
  hint.className='rdCaption';
  destination.before(previewSearch,hint);
  const report=related.find(j=>j.status==='complete')||data.jobs.find(j=>j.status==='complete');
  if(report){node('h3','Latest report');jobRow(report);}
 }
 async function send(payload){
  const endpoint=base,key=endpoint+'/'+(payload.id||'new');
  if(running.has(key)&&payload.action!=='interrupt')return;
  const token=serial,sessionGeneration=generation;
  const slow=['next','poll','publish'].includes(payload.action);
  if(slow){
   running.set(key,true);update();
   if(payload.action==='next'){
    head('Research in progress');
    node('h3',payload.query);
    node('p','You can close this panel while the search runs. Reopen Deep Research → History to review the results.');
   }else notice('Waiting for the provider. You can close this panel.');
   if(payload.action==='next'&&data.jobs.find(j=>j.id===payload.id)?.provider!=='research.gemini')
    button('Cancel active round',()=>api(endpoint,{action:'interrupt',id:payload.id}));
  }
  try{
   const result=await api(endpoint,payload);
   if(generation!==sessionGeneration)return;
   watch(endpoint,result);
   if(endpoint===current()&&drawer.open&&token===serial){running.delete(key);jobId=result.id;await refresh();}
   else notify(result.status==='review'?'Research round finished. Review the next query in Deep Research.':'Deep Research status changed to '+result.status+'.');
   return true;
  }catch(e){
   if(!drawer.open||endpoint!==current())notify('Research paused. Reopen its history to check progress.');
   else if(token===serial){
    if(payload.action==='next'){running.delete(key);try{await refresh();}catch{button('Refresh status',refresh);}}
    notice(e.message);
   }
  }finally{if(slow){running.delete(key);update();}}
 }
 function detail(){
  const job=data.jobs.find(x=>x.id===jobId);
  if(!job||job.status==='unavailable'){jobId=null;home();return;}
  const origin=data.origins.find(o=>o.key===job.origin.key),last=job.reports.at(-1);
  head(job.status==='complete'?'Research report':job.status==='review'?'Preview search':'Deep Research');
  const bar=node('div');bar.className='rdBar';
  button('← History',showHistory,bar).className='rdText';
  button('Refresh status',refresh,bar).className='rdText';
  node('small',stateLabel(job)+' · '+job.origin.label);
  node('h3',job.objective);
  if(job.status==='paused')node('p','Your plan is saved. Resume to review the next search before sending it.');
  if(job.status==='pending')node('p','You can close this panel. Return to Deep Research → History to check progress.');
  if(job.status==='interrupted')node('p','The last round was interrupted. Resume to review your next search.');
  if(running.has(base+'/'+job.id)&&job.status!=='complete'){
   node('p','Working on this investigation. You can close the panel and return from History.');
   return;
  }
  const meta=node('details');node('summary','Search details & actions',meta);
  const info=(tag,text)=>node(tag,text,meta);
  info('p','Source revision '+job.origin.revision.slice(0,12)+' / '+new Date(job.started).toLocaleString());
  for(const pin of job.selected)info('p','Local selection '+(data.origins.find(o=>o.key===pin.key)?.label||pin.key)+' / '+pin.revision.slice(0,12));
  if(job.parent)button('Original investigation',()=>{jobId=job.parent;detail();});
  if(job.stale)node('strong','Source revision changed. Review the current content before applying a change.');
  info('p',job.provider+' / '+job.model+' / '+job.steps.length+' rounds / '+Math.round((job.elapsed||0)/1000)+'s. Estimate $'+job.estimate/1000+' / reserved $'+job.steps.reduce((n,s)=>n+(s.mills||0),0)/1000+'.');
  for(const step of job.steps){
   if(step.credits!=null)info('p','Search usage '+step.credits+' credits');
   if(step.usage)info('p','Provider usage '+JSON.stringify(step.usage));
  }
  if(job.provider!=='local')info('p','Actual billing is available from your provider.');
  const list=info('ol');
  for(const [i,q] of job.queries.entries())node('li',q+(job.steps[i]?' - '+job.steps[i].notes:''),list);
  const run=(action,extra={})=>send({action,id:job.id,version:job.version,...extra});
  if(job.status==='review'&&data.rights.research){
   if(job.steps.length)node('p',job.steps.at(-1).notes);
   node('small','Round '+(job.steps.length+1)+' of '+job.limit+' · '+(job.provider==='local'?'DDGS and DeGoog':job.provider));
   const query=field('Public query',job.queries[job.steps.length]||job.objective);query.maxLength=240;
   node('p','Only this query goes to the search provider. Search services may forward it.'+(job.provider==='research.gemini'?' Gemini stores background interactions and charges can exceed estimates.':''));
   const notes=node('details');node('summary','Private notes for local analysis',notes);
   const instructions=field('Local instructions',job.instructions);notes.append(instructions.parentElement);instructions.placeholder=job.clarification;
   instructions.maxLength=400;
   button(job.steps.length?'Search next round':'Start research',()=>run('next',{query:query.value,index:job.steps.length,instructions:instructions.value})).className='primary';
   button('Save edits',()=>run('edit',{query:query.value,instructions:instructions.value}));
   button('Pause',async()=>{
    if(query.value!==(job.queries[job.steps.length]||job.objective)||instructions.value!==(job.instructions||'')){
     notice('Save your edits before pausing.');return;
    }
    await run('stop');
   });
   const recovery=node('details',null,meta);node('summary','Recovery',recovery);
   button('Reconcile interrupted reservation',()=>run('recover'),recovery);
  }
  if(data.rights.research&&['paused','interrupted'].includes(job.status))button('Resume',()=>run('resume')).className='primary';
  if(data.rights.research&&['pending','submitting'].includes(job.status))button('Check provider progress',()=>run('poll'));
  if(data.rights.research&&['review','paused','pending','interrupted'].includes(job.status))button('Cancel investigation',()=>run('cancel'),meta);
  if(data.rights.research&&['review','paused','interrupted','failed'].includes(job.status)&&job.steps.length)button('Finish report',()=>run('finish'));
  if(['uncertain','submitting'].includes(job.status))node('p','Unconfirmed submission. Do not send another request.');
  if(job.status==='complete'&&origin.kind==='qa')node('p','Testing considerations only. Run the required checks and attach independent QA evidence.');
  if(job.status!=='complete')drawer.append(meta);
  for(const revision of job.reports){
   const block=node('details');block.open=revision===last;
   node('summary','Report '+revision.revision+(revision.approved?' / approved':''),block);
   const article=node('article',null,block);
   for(const part of revision.text.split(/(EV-\d+)/)){
    const source=job.sources.find(s=>s.evidence_id===part&&/^https?:\/\//i.test(s.url));
    if(!source){article.append(part);continue;}
    const link=node('a',part,article);link.rel='noopener noreferrer';link.href=source.url;link.target='_blank';
   }
  }
  const sources=node('details');sources.hidden=!job.sources.length;node('summary','Evidence ('+job.sources.length+')',sources);
  for(const s of job.sources){
   if(!/^https?:\/\//i.test(s.url))continue;
   const a=node('a',s.evidence_id+' / '+s.title,sources);a.href=s.url;a.target='_blank';a.rel='noopener noreferrer';
  }
  if(job.status==='complete'){drawer.append(meta);if(data.rights.research||data.rights.approve||data.rights.shareProject)node('h3','Use this report');}
  if(job.status==='complete'&&data.rights.approve&&last?.ids.length&&!last.approved)node('p','Approval shares the objective, report and evidence with this Feature. Review for confidential material first.');
  if(job.status==='complete'&&last?.ids.length&&!last.approved&&data.rights.approve){
   const decision=last.conflict?field('Decision on conflicting evidence'):null;
   button('Approve research for planning',()=>run('approve',{decision:decision?.value}));
  }
  if(data.rights.research)button(job.linked?'Retain as reference only':'Link to originating item',()=>run(job.linked?'reference':'link'),meta);
  if(data.rights.research&&['complete','failed','cancelled'].includes(job.status))button(job.status==='complete'?'Ask a follow-up question':'Retry with a new plan',()=>{
   selected=origin.key;jobId=null;drafts.set(base+'|'+selected+(origin.kind==='blocker'?'|'+origin.revision:''),{objective:job.objective,instructions:job.instructions,keys:job.selected.filter(pin=>data.origins.some(x=>x.key===pin.key)).map(pin=>pin.key),parent:job.id,connection:job.connectionId||'local'});home();
  });
  if(data.rights.shareProject&&job.status==='complete'&&last?.ids.length){
   const share=node('details');node('summary','Share with all project features',share);
   if(job.sharedReport)node('p','Approved and shared as Project research.',share);
   else if(!job.stale){
    node('p','Review the report and citations for confidential material. This shares the report with all authorized Features in this Project.',share);
    const decision=last.conflict?field('Decision on conflicting evidence'):null;
    if(decision)share.append(decision.parentElement);
    button('Approve and save to Project knowledge',()=>run('shareProject',{confirmed:true,report:last.revision,decision:decision?.value}),share);
   }
  }
  if(!last?.approved)return;
  const sharing=node('details');node('summary','Publish or save to knowledge',sharing);
  if(data.rights.publish)for(const c of data.connections.filter(c=>c.providerId==='docs.outline'))
   button('Publish to '+c.label,()=>run('publish',{connectionId:c.connectionId}),sharing);
  if(last.publication)node('p','Publication '+last.publication.state);
  for(const target of ['project','feature'])if(data.rights[target])button('Save to '+target+' knowledge',async()=>{
   await api('folder-rag/source-add',{projectId:target==='project'?data.projectId:scope().id,scope:target,featureId:scope().id,investigation:job.id,revision:last.revision});
   notice('Saved to '+target+' knowledge.');
  },sharing);
  if(job.decisions.some(d=>d.action==='reject'))node('p','Previous suggestion rejected. Review any replacement separately.');
  if(job.change){
   node('p','Change '+(job.answerState||job.change.state)+' / '+job.change.text);
   if(job.change.state==='submitting'){
    node('p','Check for a saved change before considering any replacement.');
    button('Check saved change',()=>run('reconcile'));return;
   }
   if(job.answerState==='proposed'&&job.change.result&&job.change.action==='blocker'&&data.rights.approve&&origin.editable&&job.change.revision===origin.revision){
    const {id,version}=job.change.result;
    node('p','Answer version '+version+' / scope '+JSON.stringify(origin.scope));
    const reviewed=field('I reviewed the answer and its scope',null,'input');reviewed.type='checkbox';
    button('Approve blocker answer',async()=>{
     if(!reviewed.checked)return notice('Confirm the answer scope.');
     await api(base.replace(/research$/,'blockers/decide'),{action:'approve',answers:[{id,version,scope:origin.scope,reviewed:true,researchRevision:origin.questionRevision}]});
     await refresh();
    });
   }
   return;
  }
  if(job.selected.some(pin=>data.origins.find(o=>o.key===pin.key)?.revision!==pin.revision)){
   node('p','Selected knowledge changed. Start follow-up research with current sources.');return;
  }
  const action=origin.artifact?'document':origin.kind;
  if(!origin.editable||!data.rights[action])return;
  node('h3',action==='story'?'Acceptance criteria':action==='blocker'?'Proposed answer':'Proposed revision');
  node('strong','Existing content');const existing=node('article',origin.text);
  if(origin.truncated)button('Review full current content',async()=>{
   const result=await api(base,{action:'preview',origin:origin.key,revision:origin.revision});
   existing.textContent=result.text;confirm.disabled=false;
  });
  const recommendation=last.approvedText.split('Recommendations\n\n').at(-1).split('\n\n')[0];
  const proposal=field('Proposed change',recommendation.startsWith('Verify original')?
   last.approvedText.split('Key findings\n\n')[1]?.split('\n\n')[0]:recommendation);
  node('p','Reason: '+job.objective+'. Evidence: '+Object.values(last.mapping).join(', '));
  node('p',action==='story'?'Adds a criterion and requires renewed plan review.':action==='epic'?'Adds to Epic scope and requires renewed plan review.':action==='blocker'?'Creates a manual answer. Approve it separately in Blocking Questions.':'Appends a reviewed revision. Dependent documents may need review.');
  const confirm=field('I reviewed the current revision and evidence',null,'input');confirm.type='checkbox';confirm.disabled=origin.truncated;
  const args=()=>({text:proposal.value,reviewedRevision:origin.revision,confirmed:confirm.checked});
  button(action==='blocker'?'Submit for answer review':'Accept reviewed change',()=>run(action,{...args(),complete:action==='blocker'}));
  button('Reject suggestion',()=>run('reject',args()));
 }
 window.openBlockerResearch=async(feature,q)=>{
  const endpoint='features/'+feature+'/research';
  if(current()!==endpoint)return notify('Return to the selected Feature to research this question.');
  base=endpoint;selected='blocker/'+q.id;jobId=null;highlight='';
  head('Loading research');drawer.showModal();
  try{await refresh(q);}catch(e){if(current()===endpoint)notice(e.message);}
 };
 launch.onclick=async()=>{
  base=current();if(!base)return;
  selected=jobId=null;head('Loading research');drawer.showModal();
  try{await refresh();}catch(e){notice(e.message);}
 };
 update();
 return update;
};

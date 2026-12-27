(function(global){
 'use strict';
 const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const titles={documents:'Compare documents',link:'Link existing work package'};
 const descriptions={documents:'Find conflicts between approved document revisions.',link:'Link an existing OpenProject work package to this project.'};
 function setup(host){
  if(!host||host.querySelector('[data-support-nav]'))return;
  host.classList.add('planningSupport');
  host.innerHTML='<header class="supportHeader"><h2>Advanced Tools</h2><div class="supportHeaderActions" data-support-nav aria-label="Advanced Tools actions">'+Object.entries(titles).map(([id,label])=>'<button type="button" data-support-target="'+id+'" hidden>'+label+'</button>').join('')+'</div></header><div class="supportInlineTools" hidden><header><h3 data-inline-title></h3><button type="button" data-inline-close>Close results</button></header>'+['documents'].map(id=>'<div data-support-panel="'+id+'" hidden></div>').join('')+'</div><dialog class="supportDrawer" aria-labelledby="supportDrawerTitle"><div class="supportDrawerHeader"><h3 id="supportDrawerTitle">Link existing work package</h3><button type="button" data-support-close aria-label="Close project tool">Close</button></div><div data-support-panel="link"><p class="supportToolDescription">'+descriptions.link+'</p></div></dialog>';
  const dialog=host.querySelector('dialog'),inline=host.querySelector('.supportInlineTools');
  host.querySelector('[data-support-close]').onclick=()=>dialog.close();
  host.querySelector('[data-inline-close]').onclick=()=>{const active=inline.querySelector('[data-support-panel]:not([hidden])')?.dataset.supportPanel;inline.hidden=true;host.querySelector('[data-support-target="'+active+'"]')?.focus();};
  host.querySelectorAll('[data-support-target]').forEach(button=>button.onclick=()=>{
   const id=button.dataset.supportTarget;
   if(id==='link'){dialog.showModal();return;}
   inline.hidden=false;host.querySelector('[data-inline-title]').textContent=titles[id];
   inline.querySelectorAll('[data-support-panel]').forEach(panel=>panel.hidden=panel.dataset.supportPanel!==id);
   const action=host.querySelector('#reconPreview');
   if(action){action.click();action.hidden=true;}
  });
 }
 function organize(host){
  if(!host?.querySelector('[data-support-nav]'))return;
  for(const child of [...host.children]){
   if(child.matches('.supportHeader,.auditReview,.supportDrawer,.supportInlineTools'))continue;
   const title=child.getAttribute('aria-label')||child.querySelector('h2')?.textContent||'';
   const group=/Link Existing Work Package/i.test(title)?'link':/Reconciliation|Document/i.test(title)?'documents':null;
   if(group)host.querySelector('[data-support-panel="'+group+'"]').append(child);
   else if(/maintenance/i.test(title))child.remove();
  }
  for(const id of Object.keys(titles))host.querySelector('[data-support-target="'+id+'"]').hidden=!host.querySelector('[data-support-panel="'+id+'"]>section');
 }
 async function reference(project,host,{api,loadReport}){
  const report=!!loadReport;
  const mount=report?document.createElement('div'):host?.querySelector('[data-support-reference]'),network=host?.querySelector('[data-support-network]');if(!mount||!network)return;
  const refresh=host.querySelector('[data-network-refresh]'),detail=host.querySelector('[data-network-detail]');
  const load=async()=>{
   refresh.disabled=true;network.setAttribute('aria-busy','true');network.textContent='Loading project dependencies…';mount.textContent='Loading story order…';detail.replaceChildren();
   try{
    const data=await (report?loadReport():api('features/'+project.id+'/delivery-queue'));if(!network.isConnected)return;
    const stories=data.stories||[],byId=new Map(stories.map(story=>[String(story.id),story]));
    if(!report)mount.innerHTML=stories.length?'<ol class="supportOrderList">'+stories.map(story=>'<li><button type="button" data-reference-story="'+escape(story.id)+'">#'+escape(story.id)+' '+escape(story.title)+'</button><small>'+escape(String(story.state||'').replaceAll('_',' '))+'</small></li>').join('')+'</ol><details><summary>How to read the network</summary><p>Arrows run from a prerequisite to the story it unlocks. Select a story to inspect its prerequisites and blockers. Decisions and delivery actions are in OpenProject Management.</p></details>':'<p>No published stories yet.</p>';
    if(!stories.length){network.innerHTML='<div class="supportNetworkEmpty"><h4>No dependency network yet</h4><p>Publish project stories to see their prerequisites and implementation order.</p></div>';return;}
    const inspect=story=>{
     const prerequisites=(story.dependencies||[]).map(id=>byId.get(String(id))),dependents=stories.filter(row=>(row.dependencies||[]).some(id=>String(id)===String(story.id)));
     detail.innerHTML='<article class="supportNetworkSelection"><h4>#'+escape(story.id)+' '+escape(story.title)+'</h4><p>'+escape(String(story.state||'').replaceAll('_',' '))+'</p><dl><div><dt>Prerequisites</dt><dd>'+((story.dependencies||[]).map((id,i)=>'#'+escape(id)+' '+escape(prerequisites[i]?.title||'Unresolved reference')).join('<br>')||'None')+'</dd></div><div><dt>Unlocks</dt><dd>'+(dependents.map(row=>'#'+escape(row.id)+' '+escape(row.title)).join('<br>')||'No dependent stories')+'</dd></div></dl>'+((story.blockers||[]).length?'<h5>Blockers</h5><ul>'+story.blockers.map(blocker=>'<li>'+escape(blocker)+'</li>').join('')+'</ul>':'')+'</article>';
     host.querySelectorAll('[data-network-story],[data-reference-story]').forEach(item=>item.setAttribute('aria-pressed',String((item.dataset.networkStory||item.dataset.referenceStory)===String(story.id))));
    };
    network.innerHTML='<div class="supportGraphToolbar"><div class="supportGraphControls"><button type="button" data-graph-fit>Fit network</button><button type="button" data-graph-out aria-label="Zoom out dependency network">−</button><output data-graph-scale aria-live="polite"></output><button type="button" data-graph-in aria-label="Zoom in dependency network">+</button></div><div class="supportNetworkLegend"><span data-state="blocked">Waiting</span><span data-state="ready">Ready</span><span data-state="in_progress">Implementing</span><span data-state="completed">Complete</span></div></div><div class="supportGraphViewport" tabindex="0" role="region" aria-label="Scrollable dependency network"></div>';
    if(report){
     const legend=network.querySelector('.supportNetworkLegend');
     legend.innerHTML=[...new Map(stories.map(s=>[s.state,s.tone]))].map(([label,tone])=>
      '<span data-tone="'+escape(tone)+'">'+escape(label)+'</span>').join('');
    }
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),positions=new Map(),rows=new Map();
    const svgNode=(tag,attrs,text)=>{const item=document.createElementNS(ns,tag);for(const [key,value] of Object.entries(attrs))item.setAttribute(key,String(value));if(text!=null)item.textContent=text;return item;};
    for(const story of stories){const level=Math.max(0,Number(story.level)||0),row=rows.get(level)||0;positions.set(String(story.id),{x:24+level*280,y:24+row*112});rows.set(level,row+1);}
    const width=Math.max(700,(Math.max(...rows.keys())+1)*280),height=Math.max(340,Math.max(...rows.values())*112+48);
    svg.setAttribute('viewBox','0 0 '+width+' '+height);svg.setAttribute('width',width);svg.setAttribute('height',height);svg.setAttribute('aria-label','Project story dependencies');svg.setAttribute('role','group');
    const markerId='supportArrow-'+String(project.id).replace(/[^a-z0-9_-]/gi,'');const defs=svgNode('defs',{}),marker=svgNode('marker',{id:markerId,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:6,markerHeight:6,orient:'auto'});marker.append(svgNode('path',{d:'M 0 0 L 10 5 L 0 10 z',fill:'#8da2af'}));defs.append(marker);svg.append(defs);
    for(const edge of data.edges||[]){const a=positions.get(String(edge.from)),b=positions.get(String(edge.to));if(a&&b)svg.append(svgNode('path',{d:'M '+(a.x+228)+' '+(a.y+38)+' C '+(a.x+254)+' '+(a.y+38)+', '+(b.x-26)+' '+(b.y+38)+', '+b.x+' '+(b.y+38),class:'supportGraphEdge','marker-end':'url(#'+markerId+')'}));}
    for(const story of stories){const pos=positions.get(String(story.id)),item=svgNode('g',{'data-network-story':story.id,'data-state':story.state,tabindex:0,role:'button','aria-pressed':'false','aria-label':'Story #'+story.id+': '+story.title});item.append(svgNode('rect',{x:pos.x,y:pos.y,width:228,height:80,rx:8}),svgNode('title',{},story.title),svgNode('text',{x:pos.x+14,y:pos.y+21,class:'supportGraphId'},'#'+story.id+'   '+String(story.state||'').replaceAll('_',' ')));
     const lines=[''];for(const word of String(story.title).split(/\s+/)){if((lines.at(-1)+' '+word).trim().length>29&&lines.at(-1))lines.push(word);else lines[lines.length-1]=(lines.at(-1)+' '+word).trim();}lines.slice(0,2).forEach((line,i)=>item.append(svgNode('text',{x:pos.x+14,y:pos.y+43+i*17},line+(i===1&&lines.length>2?'…':''))));
     if(report)item.dataset.tone=story.tone;
     item.onclick=()=>inspect(story);item.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();inspect(story);}};svg.append(item);
    }
    const viewport=network.querySelector('.supportGraphViewport');viewport.append(svg);
    let scale=1;
    const zoom=value=>{scale=Math.max(.12,Math.min(2,value));svg.style.width=Math.round(width*scale)+'px';svg.style.height=Math.round(height*scale)+'px';network.querySelector('[data-graph-scale]').textContent=Math.round(scale*100)+'%';};
    const fit=()=>{zoom(Math.min(1,(viewport.clientWidth-2)/width));viewport.scrollLeft=0;viewport.scrollTop=0;};
    network.querySelector('[data-graph-fit]').onclick=fit;network.querySelector('[data-graph-in]').onclick=()=>zoom(scale*1.25);network.querySelector('[data-graph-out]').onclick=()=>zoom(scale/1.25);
    if(report)zoom(1.05);
    else requestAnimationFrame(()=>{if(viewport.clientWidth)fit();});

    mount.querySelectorAll('[data-reference-story]').forEach(button=>button.onclick=()=>inspect(byId.get(button.dataset.referenceStory)));
   }catch(error){network.innerHTML='<div class="supportNetworkEmpty"><h4>Dependency network could not be loaded</h4><p>'+escape(error.message)+'</p><p>Use Refresh network to try again.</p></div>';mount.textContent='Story order is unavailable until the network loads.';}
   finally{refresh.disabled=false;network.removeAttribute('aria-busy');}
  };refresh.onclick=load;await load();
 }
 function workFor(q,data,delivery,tasks){
  const rows=[],keys=new Set();
  for(const l of q.stories){
   const id=String(l.story_id);
   if(l.state==='dismissed'||keys.has(id))continue;
   keys.add(id);
   const s=data.stories?.find(s=>String(s.story_id)===id),d=delivery.find(s=>String(s.id)===id);
   const task=tasks.find(t=>String(t.id)===id);
   const remaining=data.questions.filter(other=>other.id!==q.id&&other.stories.some(x=>String(x.story_id)===id&&x.state==='active')).map(o=>o.question);
   remaining.push(...(s?.other_blocks||[]));
   if(s?.failure)remaining.push(s.failure);
   if(task?.active)remaining.push('Task already active');
   if(!s)remaining.push('Readiness unknown');
   if(s?.release_receipt)remaining.push('Previously released');
   const prerequisites=d?.dependencyState==='waiting'?['Implementation prerequisites '+(d.dependencies||[]).join(', ')]:[];
   const status=task?.status||d?.trackerStatus;
   if(!status||status.toLowerCase()!=='needs clarification')remaining.push(status||'Tracker status unknown');
   rows.push({id,label:(task||String(q.scope?.task_id)===id?'Task #':'Story #')+id,remaining:[...remaining,...prerequisites],ready:l.state==='active'&&!remaining.length});
  }
  const technical=new Map();
  const scopedTask=tasks.find(t=>String(t.id)===String(q.scope?.task_id));
  if(scopedTask&&!keys.has(String(scopedTask.id)))technical.set('id/'+scopedTask.id,'Task #'+scopedTask.id+' / '+scopedTask.title);
  for(const {original:o} of [...(q.origins||[]),{original:q.scope}]){
   if(!o?.task_key||!keys.has(String(o.story_id)))continue;
   const task=tasks.find(t=>String(t.parent)===String(o.story_id)&&t.taskKey===o.task_key);
   if(task&&(task===scopedTask||keys.has(String(task.id))))continue;
   technical.set(o.story_id+'/'+o.task_key,'Task '+(task?'#'+task.id:o.task_key)+' · '+(o.task_title||'Story #'+o.story_id));
  }
  return {rows,tasks:[...technical.values()],count:rows.length+technical.size,ready:rows.filter(r=>r.ready).length};
 }
 function impact(q,delivery,work){
  const prior=[...q.answers].reverse().find(a=>(a.state==='superseded'||q.state==='superseded'&&a.state==='approved')&&(q.reliance?.some(l=>l.answer_id===a.id)||a.wasApproved));
  if(!prior)return '';
  const next=[...q.answers].reverse().find(a=>a.version>prior.version&&['approved','proposed'].includes(a.state));
  const normalize=a=>JSON.stringify([a.complete,a.content.response.trim().replace(/(\p{L}|\d) +(?=\p{L}|\d)/gu,'$1 '),a.content.assumptions||[],a.content.uncertainties||[],a.content.implications||[]]);
  const cosmetic=next&&normalize(prior)===normalize(next);
  const ids=[...new Set((q.reliance||[]).filter(l=>l.answer_id===prior.id).map(l=>String(l.story_id)))];
  const heading=cosmetic?'Cosmetic edit':next?'Potential material change':'Decision withdrawn';
  const rows=(ids.length?ids:work.rows.map(r=>r.id)).map(id=>{
   const d=delivery.find(s=>String(s.id)===id),t=d?.trace||{};
   const facts=[t.plan?'Plan '+t.plan:'Plan unknown',t.implementation&&'Implementation approved',(t.active||d?.job)&&'Active development',...(t.prs||[]).map(id=>'PR '+id),t.qa&&'QA completed',t.merged&&'Merged'].filter(Boolean);
   if(!d)facts.push('Delivery history unavailable');
   const action=cosmetic?'No delivery change suggested.':t.merged?'Plan follow-up work and QA.':t.qa?'Repeat QA on the current PR head.':t.active||d?.job||t.implementation||t.prs?.length?'Review implementation and arrange QA.':'Review for re-grooming.';
   return '<li>'+escape(work.rows.find(r=>r.id===id)?.label||'Work item #'+id)+' · '+escape(facts.join(' · '))+'<p>'+action+'</p></li>';
  });
  return '<details class="supportDetails"><summary>'+heading+' · impact of replacing v'+prior.version+'</summary><p>'+(ids.length?'Recorded answer dependencies':'Prior reliance unknown. Current links are possible matches only')+'. Task and plan links do not prove implementation use. Missing delivery evidence is unknown. No delivery state is changed.</p><ul>'+rows.join('')+work.tasks.map(label=>'<li>'+escape(label)+' (possible task impact)</li>').join('')+'</ul></details>';
 }
 function investigation(q,work,delivery){
  const notes=(q.origins||[]).map(o=>o.classification).filter(Boolean);
  const items=notes.map(c=>'<li>'+escape([c.justification,c.gap,c.investigation?.coverage&&'Retained sources / '+c.investigation.coverage,...(c.evidence_ids||[]),...(c.investigation?.sources||[])].filter(Boolean).join(' · '))+(c.investigation?.related||[]).map(l=>'<p>'+escape(l.source+' · '+l.text)+'</p>').join('')+'</li>');
  return '<p><strong>'+work.count+' affected · '+work.ready+' could resume grooming after publication</strong></p>'+
   '<details class="supportDetails"><summary>Work and remaining dependencies</summary><ul>'+work.rows.map(r=>'<li>'+escape(r.label)+' · '+escape(r.remaining.join(' · ')||(r.ready?'No other recorded blockers':'Already linked'))+'</li>').join('')+work.tasks.map(t=>'<li>'+escape(t)+'</li>').join('')+'</ul><p>Readiness is checked again before release. Technical tasks without their own link are excluded from the resume estimate.</p></details>'+
   '<details class="supportDetails"><summary>Investigation · '+(items.length?items.length+(items.length===1?' record':' records'):'No recorded findings')+'</summary><ul>'+items.join('')+'</ul></details>'+
   (q.decision_options?.recommended?'<p>Recommendation · '+escape(q.decision_options.recommended)+'</p>':'')+
   impact(q,delivery,work)+(global.openBlockerResearch?'<button type="button" data-research>Deep Research & history</button>':'');
 }
 async function decisions(project,host,{api,storyId=null,questionIds=null,embedded=false,initial=null,delivery=[],tasks=[],onChange=()=>{}}){
  if(!embedded&&global.storyExecutionUI)return global.storyExecutionUI.render(project,host,{api});
  const base='features/'+project.id+'/blockers';let data,selected=null,filter='active',query='',working=false;
  const inbox=Boolean(initial);let sort='affected',full;
  const cache=new WeakMap();
  const work=q=>{
   if(!cache.has(q))cache.set(q,workFor(q,full,delivery,tasks));
   return cache.get(q);
  };
  if(embedded&&!initial)filter='all';
  let editor=null,reviewed=null,pollTimer=null;
  const linked=q=>q.stories.some(s=>s.state==='satisfied')&&q.stories.every(s=>s.state==='dismissed'||s.state==='satisfied'&&s.answer_id&&data.publications.some(p=>p.answer_id===s.answer_id&&p.state==='published')&&full.questions.some(q=>q.answers.some(a=>a.id===s.answer_id&&a.state==='approved'&&a.complete)));
  const state=q=>{const a=latest(q);return ['dismissed','superseded'].includes(q.state)?'Closed':q.state==='published'?'Published':linked(q)?'Published answer linked':q.state==='partial'?'Partially answered':a?.state==='proposed'?'Proposed':a?.state==='approved'?'Publication pending':'Needs an answer'};
  const latest=q=>[...(q.answers||[])].sort((a,b)=>a.version-b.version).at(-1);
  function matches(q){
   if(filter==='all')return true;
   if(filter==='published')return q.state==='published'||linked(q);
   if(['published','dismissed','superseded'].includes(q.state)||linked(q))return false;
   if(filter==='proposed')return latest(q)?.state==='proposed';
   if(filter==='partial')return q.state==='partial';
   return filter==='active'||state(q)==='Needs an answer';
  }
  const list=()=>data.questions.filter(q=>matches(q)&&(q.question+' '+q.stories.map(s=>s.story_id).join(' ')).toLowerCase().includes(query.toLowerCase())).sort((a,b)=>sort==='affected'?work(b).count-work(a).count:0);
  const setMessage=text=>{const target=host.querySelector('[data-message]');if(target)target.textContent=text;const recovery=host.closest('.planningSupport')?.querySelector('[data-recovery-message]');if(recovery)recovery.textContent=text;};
  async function load(message=''){
   const before=selected;
   try{data=initial||await api(base);initial=null;
   const approvals=new Set((data.approvals||[]).filter(r=>r.action==='approve').map(r=>r.answer_id));
   full=data={...data,questions:data.questions.map(q=>({...q,answers:q.answers.map(a=>({...a,wasApproved:approvals.has(a.id)||a.source==='documentation'}))}))};
   if(questionIds!==null)data={...data,questions:data.questions.filter(q=>questionIds.includes(q.id))};if(storyId!==null)data={...data,questions:data.questions.filter(q=>(q.stories||[]).some(s=>String(s.story_id)===String(storyId))||String(q.scope?.story_id)===String(storyId))};if(!host.isConnected)return;selected=data.questions.some(q=>q.id===before)?before:list()[0]?.id;editor=null;reviewed=null;render();setMessage(message);clearTimeout(pollTimer);if((data.answer_revision_requests||[]).some(r=>r.status==='queued'||r.status==='running'))pollTimer=setTimeout(()=>{if(host.isConnected&&!working&&!editor)load();},3000);}catch(error){host.innerHTML='<h2>Questions could not be loaded</h2><p>'+escape(error.message)+'</p><button type="button" data-reload>Try again</button>';host.querySelector('[data-reload]').onclick=()=>load();}
  }
  async function run(action,body,success){
   if(working)return;working=true;host.setAttribute('aria-busy','true');host.querySelectorAll('button').forEach(b=>b.disabled=true);setMessage(action==='generate'?'Generating an answer with the LLM. This may take a little while…':'Working. Your request is being recorded…');
   const generate=host.querySelector('[data-generate]'),idleLabel=generate?.textContent;
   const progress=document.createElement('span');
   if(action==='generate'&&generate){generate.textContent='Generating answer…';generate.setAttribute('aria-busy','true');progress.setAttribute('role','status');progress.textContent='The LLM is preparing a revised answer. Please wait…';generate.after(progress);}
   try{const result=await api(base+'/'+action,body);const recovery=result.recovery||(action==='recover'?result:null);const errors=recovery?[...(recovery.batches||[]),...(recovery.publications||[]),...(recovery.stories||[])].filter(row=>row.error):[];await load(errors.length?'Request recorded. '+errors.length+' follow-up operation(s) still need attention. Open Delivery & recovery for details.':success||'Request recorded. The latest state is shown below.');}
   catch(error){setMessage(error.message);}
   finally{working=false;host.removeAttribute('aria-busy');if(generate?.isConnected){generate.textContent=idleLabel;generate.removeAttribute('aria-busy');}progress.remove();host.querySelectorAll('button').forEach(b=>b.disabled=false);const approve=host.querySelector('[data-approve]');if(approve)approve.disabled=!reviewed;onChange();}
  }
  function render(){
   const active=data.questions.filter(q=>!['published','dismissed','superseded'].includes(q.state)&&!linked(q));
   host.innerHTML='<div class="supportAttention"><div><h3>'+(active.length?active.length+' question'+(active.length===1?'':'s')+' need attention':'No unanswered questions')+'</h3><p>Read the question and its evidence. Save an answer, review its exact version, then approve the next step.</p></div></div><p data-message role="status"></p><div class="supportDecisionLayout"><aside class="supportQueue" aria-label="Question queue"><label>Status<select data-filter><option value="active">Needs attention</option><option value="open">Needs an answer</option><option value="proposed">Proposed</option><option value="partial">Partially answered</option><option value="published">Published</option><option value="all">All questions</option></select></label><label>Sort by<select data-sort><option value="affected">Most affected work</option><option value="created">Oldest first</option></select></label><label>Find a question or story<input type="search" data-search value="'+escape(query)+'"></label><div data-queue></div><details class="supportBatch"><summary>Generate more answers</summary><p>Generate proposals for the outstanding questions in this project. Each answer still needs review.</p><button type="button" data-all>Generate remaining answers</button></details></aside><article class="supportDecision" data-detail aria-label="Selected question"></article></div>';
   host.querySelector('[data-sort]').value=sort;
   host.querySelector('[data-sort]').onchange=e=>{sort=e.target.value;drawQueue()};
   host.querySelector('[data-filter]').value=filter;
   host.querySelector('[data-filter]').onchange=event=>{if(editor&&!confirm('Discard the unsaved answer?')){event.target.value=filter;return;}filter=event.target.value;selected=list()[0]?.id;editor=null;drawQueue();drawDetail()};
   host.querySelector('[data-search]').oninput=event=>{query=event.target.value;drawQueue()};
   host.querySelector('[data-all]').onclick=()=>{if(confirm('Generate draft answers for outstanding questions in '+project.name+'? Existing approved answers will not be replaced.'))run('generate',{key:crypto.randomUUID(),explicit:true},'Answer generation requested. Review the saved proposals when they are available.')};
   if(embedded&&!inbox){host.classList.add('storyQuestionEditor');host.querySelector('[data-all]').onclick=()=>run('generate',{key:crypto.randomUUID(),explicit:true,ids:active.map(q=>q.id)},'Draft answers requested for this story. Review each saved version before approving.');host.querySelector('[data-all]').disabled=!active.length;}
   drawQueue();drawDetail();if(!embedded)renderRecovery();renderAnswerRevisions();
  }
  function renderAnswerRevisions(){
   const rows=data.answer_revisions||[],pending=(data.answer_revision_requests||[]).filter(r=>r.status!=='succeeded');if(!rows.length&&!pending.length)return;
   const section=document.createElement('section');section.setAttribute('aria-label','Updated story revisions');
   section.innerHTML='<h3>Updated story revisions</h3><p>Confirmed answers are applied to the saved story. Unaffected criteria are preserved. OpenProject owns the current story status.</p>'+rows.map(r=>'<details class="supportDetails"><summary>Story #'+escape(r.story_id)+' · revision '+escape(r.revision)+' · '+(r.receipt?'Applied to story':'Saved for review')+'</summary><h4>Acceptance criteria</h4><ol>'+r.result.output.acceptance_criteria.map(c=>'<li>'+escape(c)+'</li>').join('')+'</ol><h4>Answers applied</h4><ul>'+r.result.applications.map(a=>{const q=data.questions.find(q=>q.answers.some(answer=>answer.id===a.answer_id)),answer=q?.answers.find(answer=>answer.id===a.answer_id);return '<li>'+escape(q?.question||a.answer_id)+' · answer version '+escape(answer?.version)+' · '+escape(a.outcome.replaceAll('_',' '))+'<p>'+escape(a.explanation)+'</p></li>';}).join('')+'</ul>'+(r.result.output.ambiguities.length?'<h4>Remaining gaps</h4><ul>'+r.result.output.ambiguities.map(q=>'<li>'+escape(q)+'</li>').join('')+'</ul>':'<p>No remaining clarification gaps in this revision.</p>')+'</details>').join('');
   if(pending.length)section.insertAdjacentHTML('afterbegin',pending.map(r=>'<p role="status">'+(r.status==='needs_retry'?'Answer application needs attention: '+escape(r.failure_reason):'Applying confirmed answers. The story remains in its current stage while the revision is prepared.')+'</p>').join(''));
   host.append(section);
  }
  function drawQueue(){const rows=list();host.querySelector('[data-queue]').innerHTML=rows.map(q=>'<button type="button" class="supportQuestion" data-question="'+escape(q.id)+'" aria-pressed="'+(selected===q.id)+'"><span class="supportState">'+state(q)+'</span><strong>'+escape(q.question)+'</strong><small>'+work(q).count+' affected · '+work(q).ready+' could resume'+'</small></button>').join('')||'<p class="supportEmpty">No matching questions. Choose Published or All questions to review or redraft an existing answer.</p>';host.querySelectorAll('[data-question]').forEach(button=>button.onclick=()=>{if(editor&&!confirm('Discard the unsaved answer?'))return;selected=button.dataset.question;editor=null;reviewed=null;drawQueue();drawDetail()})}
  function contentLines(value){return (value||[]).map(v=>typeof v==='string'?v:JSON.stringify(v)).join('\n')}
  function drawDetail(){
   const mount=host.querySelector('[data-detail]'),q=data.questions.find(q=>q.id===selected);
   if(!q){mount.innerHTML='<h3>Choose a question to continue</h3><p>Its affected work, proposed answer and next action appear here.</p>';return;}
   if(linked(q)&&!latest(q)){
    const answers=[...new Set(q.stories.map(s=>s.answer_id).filter(Boolean))].map(id=>full.questions.flatMap(q=>q.answers).find(a=>a.id===id)).filter(Boolean);
    mount.innerHTML='<div class="supportDecisionBody"><h3>'+escape(q.question)+'</h3><p>Resolved using an existing published answer. No additional answer or approval was created.</p>'+investigation(q,work(q),delivery)+answers.map(a=>'<h4>Published answer version '+escape(a.version)+'</h4><p>'+escape(a.content.response)+'</p>').join('')+'<p>The current OpenProject story determines the next handoff.</p></div>';
    const research=mount.querySelector('[data-research]');
    if(research)research.onclick=()=>global.openBlockerResearch(project.id,q);
    return;
   }
   const a=latest(q),publication=data.publications.find(p=>p.answer_id===a?.id),published=publication?.state==='published'&&a?.state==='approved'&&q.state==='published',complete=a?.complete;
   const stage=editor?1:!a?0:a.state==='proposed'?2:3;
   let html='<ol class="supportWorkflow" aria-label="Answer workflow">'+['Question','Answer','Review','Publication'].map((name,i)=>'<li '+(i===stage?'aria-current="step"':'')+'>'+name+'</li>').join('')+'</ol><div class="supportDecisionBody"><span class="supportState">'+state(q)+'</span><h3>'+escape(q.question)+'</h3><p>'+escape(q.reason)+'</p><div class="supportRequirement"><strong>What this affects</strong><p>'+escape(q.requirement)+'</p><p>'+escape(q.stories.map(s=>'Story #'+s.story_id+' ('+s.state+')').join(', ')||'Project scope')+'</p></div>';
   html+=investigation(q,work(q),delivery);
   const references=a?.content?.evidence||[];
   if(references.length)html+='<div class="supportEvidence"><strong>Evidence for this answer</strong><ul>'+references.map(ref=>'<li>'+escape(typeof ref==='string'?ref:ref.title||ref.url||JSON.stringify(ref))+'</li>').join('')+'</ul></div>';
   if(editor){
    html+='<label>Answer<textarea data-response rows="7">'+escape(editor.response||'')+'</textarea></label><details class="supportDetails"><summary>Evidence and remaining uncertainty</summary>'+['evidence','assumptions','uncertainties','implications','alternatives'].map(key=>'<label>'+({evidence:'Evidence references',assumptions:'Assumptions',uncertainties:'Remaining questions',implications:'Implications',alternatives:'Alternatives'})[key]+'<textarea data-part="'+key+'">'+escape(contentLines(editor[key]))+'</textarea></label>').join('')+'</details><label class="supportCheck"><input type="checkbox" data-complete '+(editor.complete?'checked':'')+'> This answer completely addresses the question and its scope</label><p class="muted">Leave unchecked if further information is required.</p><div class="supportActions"><button type="button" data-cancel>Discard edits</button>'+(['open','partial'].includes(q.state)?'<button type="button" data-generate>Ask LLM</button>':'')+'<button type="button" class="primary" data-save>Save answer for review</button></div>';
   }else if(a){
    html+='<h4>Answer version '+a.version+'</h4><p class="supportAnswer">'+escape(a.content.response)+'</p>'+(a.content.uncertainties?.length?'<div class="supportRequirement"><strong>Remaining questions</strong><p>'+escape(contentLines(a.content.uncertainties))+'</p></div>':'');
    if(a.state==='proposed')html+='<label class="supportCheck"><input type="checkbox" data-reviewed> I reviewed version '+a.version+' and its applicable scope.</label><p class="muted">'+(complete?'Approving this complete answer queues publication to Outline and rechecks story readiness. Other dependencies can still prevent release.':'This is a partial answer. Approval will not release the story.')+'</p><div class="supportActions"><button type="button" data-edit>Edit answer</button><button type="button" data-generate>Ask LLM</button><button type="button" data-reject>Reject answer</button><button type="button" class="primary" data-approve disabled>'+(complete?'Approve and publish':'Approve partial answer')+'</button></div>';
    else if(q.state==='partial'&&a.state==='approved')html+='<p>Partial answer approved. Complete the remaining decision before publication.</p><div class="supportActions"><button type="button" data-edit>Complete answer</button><button type="button" data-generate>Ask LLM</button></div>';
    else html+='<div class="supportRequirement"><strong>'+(published?'Published and available to grooming':a.state==='approved'?'Publication has not completed':'A new answer is needed')+'</strong><p>'+(published?'Use Resume Story to check the remaining prerequisites.':a.state==='approved'?'Check Delivery & recovery for publication errors before retrying.':'Prepare a revised answer and review the new version.')+'</p></div><div class="supportActions">'+(['open','partial'].includes(q.state)?'<button type="button" data-edit>Write a revised answer</button><button type="button" data-generate>Ask LLM</button>':'<button type="button" data-reopen>Reopen to draft a new answer</button>')+(!embedded&&q.stories.length?'<button type="button" data-evaluate>Check story readiness</button>':'')+'</div>';
   }else html+='<h4>Next: prepare an answer</h4><p>Generate a proposal from the project evidence, or write an answer yourself. Nothing is approved by generating a draft.</p><div class="supportActions"><button type="button" data-edit>Write an answer</button><button type="button" class="primary" data-generate>Ask LLM</button></div>';
   html+='<details class="supportDetails"><summary>Scope, version history and original context</summary><p>Scope: '+escape(JSON.stringify(q.scope))+'</p>'+q.answers.map(v=>'<div><strong>Version '+v.version+' · '+escape(v.state)+' · '+(v.complete?'complete':'partial')+'</strong><p>'+escape(v.content.response)+'</p>'+(data.approvals||[]).filter(r=>r.answer_id===v.id).map(r=>'<p>'+escape([r.action,r.actor,r.created_at,r.reason].filter(Boolean).join(' · '))+'</p>').join('')+'</div>').join('')+'<details><summary>Original source records</summary><pre>'+escape(JSON.stringify(q.origins||[],null,2))+'</pre></details></details></div>';
   mount.innerHTML=html;
   const on=(selector,fn)=>{const node=mount.querySelector(selector);if(node)node.onclick=fn};
   on('[data-research]',()=>global.openBlockerResearch(project.id,q));
   on('[data-edit]',()=>{editor={...(a?.content||{}),complete:false};drawDetail()});
   on('[data-cancel]',()=>{editor=null;drawDetail()});
   on('[data-generate]',()=>{if(editor&&!confirm('Discard the unsaved answer and ask the LLM for a new draft?'))return;return run('generate',{key:crypto.randomUUID(),explicit:true,ids:[q.id]},'Draft generation requested. Review its saved answer before approving.');});
   on('[data-save]',()=>{const response=mount.querySelector('[data-response]').value.trim();if(!response){setMessage('Write an answer before saving.');return;}const content={response};mount.querySelectorAll('[data-part]').forEach(node=>content[node.dataset.part]=node.value.split('\n').map(s=>s.trim()).filter(Boolean));return run('manual',{question_id:q.id,based_on_answer:a?.id,complete:mount.querySelector('[data-complete]').checked,content},'New answer version saved. Review it before approval.');});
   if(data.answer_revision_enabled&&!editor&&published&&complete&&q.stories.length){
    const actions=document.createElement('p');actions.innerHTML=q.stories.filter(story=>!data.answer_revision_story_ids||data.answer_revision_story_ids.includes(Number(story.story_id))).map(story=>'<button type="button" data-apply-story="'+escape(story.story_id)+'">Prepare update for story #'+escape(story.story_id)+'</button>').join(' ');mount.querySelector('.supportDecisionBody').append(actions);
    actions.querySelectorAll('[data-apply-story]').forEach(button=>button.onclick=()=>run('apply-answers',{story_id:Number(button.dataset.applyStory)},'Story update queued. The saved revision will appear below when answer application finishes.'));
   }
   if(data.answer_revision_enabled&&!editor&&['open','partial'].includes(q.state)){
    const choices=data.questions.filter(other=>other.id!==q.id&&other.state==='published'&&JSON.stringify(other.scope)===JSON.stringify(q.scope)).flatMap(other=>other.answers.filter(a=>a.state==='approved'&&a.complete&&data.publications.some(p=>p.answer_id===a.id&&p.state==='published')).map(a=>({question:other.question,answer:a})));
    if(choices.length){
     const reuse=document.createElement('details');reuse.className='supportDetails';reuse.innerHTML='<summary>Use an existing published answer</summary><p>Review the answer and its exact scope before linking it to this story.</p><label>Published answer<select data-published-replacement><option value="">Choose a published answer</option>'+choices.map(c=>'<option value="'+escape(c.answer.id)+'">'+escape(c.question)+' · version '+escape(c.answer.version)+'</option>').join('')+'</select></label><pre data-replacement-preview></pre><label><input type="checkbox" data-replacement-reviewed> I reviewed this answer and its applicable scope</label>'+q.stories.map(s=>'<button type="button" disabled data-use-replacement="'+escape(s.story_id)+'">Use reviewed answer for story #'+escape(s.story_id)+'</button>').join(' ');
     mount.querySelector('.supportDecisionBody').append(reuse);const select=reuse.querySelector('select'),reviewed=reuse.querySelector('input');
     const update=()=>{reuse.querySelector('[data-replacement-preview]').textContent=choices.find(c=>c.answer.id===select.value)?.answer.content.response||'';reuse.querySelectorAll('button').forEach(button=>button.disabled=!select.value||!reviewed.checked);};select.onchange=()=>{reviewed.checked=false;update();};reviewed.onchange=update;
     reuse.querySelectorAll('button').forEach(button=>button.onclick=()=>{const reason=prompt('Explain why this published answer addresses this question for this story:');if(select.value&&reviewed.checked&&reason?.trim())run('replace-dependency',{story_id:Number(button.dataset.useReplacement),question_id:q.id,answer_id:select.value,reason},'The existing published answer is linked. No new answer was requested.');});
    }
   }
   const check=mount.querySelector('[data-reviewed]');if(check)check.onchange=()=>{reviewed=check.checked?{id:a.id,version:a.version,scope:q.scope,reviewed:true}:null;mount.querySelector('[data-approve]').disabled=!reviewed};
   on('[data-approve]',()=>{if(reviewed&&confirm(complete?'Approve version '+a.version+' and queue its publication to Outline?':'Approve this partial answer without releasing the story?'))return run('decide',{action:'approve',answers:[reviewed]},'Approval recorded. Publication and readiness outcomes are shown in the updated state.');});
   on('[data-reject]',()=>{const reason=prompt('Explain why this answer needs to change:');if(reason?.trim())return run('decide',{action:'reject',reason,answers:[{id:a.id,version:a.version}]},'Answer rejected with your review reason.');});
   on('[data-reopen]',()=>{const reason=prompt('What changed or remains unresolved in this published decision?');if(reason?.trim())return run('transition',{id:q.id,state:'open',reason},'Question reopened. Earlier versions are retained in history. Choose Ask LLM to use the updated drafting prompt.');});
   on('[data-evaluate]',async()=>{const results=[];for(const story of q.stories){try{results.push(await api(base+'/evaluate',{story_id:Number(story.story_id)}));}catch(error){results.push({story:story.story_id,error:error.message});}}setMessage(results.some(r=>r.error)?results.filter(r=>r.error).map(r=>'Story #'+r.story+': '+r.error).join(' '):'Readiness checked. Refresh the work packages to see confirmed transitions.');});
  }
  function renderRecovery(){
   const parent=host.closest('.planningSupport'),target=parent?.querySelector('[data-support-panel="recovery"]');if(!target)return;
   target.querySelector('.supportEmpty')?.remove();let panel=target.querySelector('[data-blocker-recovery]');if(!panel){panel=document.createElement('section');panel.dataset.blockerRecovery='';target.prepend(panel);}
   const batches=data.batches.filter(b=>b.state!=='processed'),requests=(data.generation_requests||[]).filter(r=>r.status!=='succeeded');
   panel.innerHTML='<h3>Grooming recovery</h3><p data-recovery-message role="status"></p><p>Review interrupted project operations. Story grooming follows the current OpenProject status.</p>'+batches.map(b=>'<article class="supportRecoveryRow"><strong>Question registration '+escape(b.state)+'</strong><p>'+escape(b.error||'Awaiting processing')+'</p></article>').join('')+requests.map(r=>'<article class="supportRecoveryRow"><strong>Answer generation: '+escape(r.status)+'</strong><p>'+r.selected_count+' questions. '+escape(r.failure_reason||'Awaiting processing')+'</p><button type="button" data-request="'+escape(r.id)+'">Retry this generation request</button></article>').join('')+(!batches.length&&!requests.length?'<p>No recorded grooming failures need attention.</p>':'')+'<details class="supportDetails"><summary>Recover pending operations</summary><p>Recheck saved receipts and process pending question registration, approved publication and story-readiness work. Existing guards remain enforced.</p><button type="button" data-recover>Recover pending operations</button></details>';
   panel.querySelectorAll('[data-request]').forEach(button=>button.onclick=()=>{const request=requests.find(r=>r.id===button.dataset.request)?.request;if(request)run('generate',{...request,explicit:true},'Existing generation request retried.');});
   panel.querySelector('[data-recover]').onclick=()=>run('recover',{},'Recovery checks finished. Any remaining failures are listed here.');
  }
  host.innerHTML='<p role="status">Loading project questions…</p>';await load();
 }
 global.planningSupportUI={setup,organize,reference,decisions};
})(globalThis);

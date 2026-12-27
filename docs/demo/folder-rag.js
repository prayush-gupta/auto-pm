/* Simple project chat, enterprise search and central Auto-RAG settings. */
(()=>{'use strict';
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 async function api(route,body){const r=await fetch('/api/folder-rag/'+route,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw Object.assign(Error(data.error||'Auto-RAG unavailable'),{status:r.status});return data;}
 async function renderSettings(host){
  host.innerHTML='<p role="status">Loading Auto-RAG settings…</p>';const section=host,live=()=>section.isConnected;
  try{
   const cfg=await api('settings');if(!live())return;
    const field=(name,title,description,type='number',attributes='')=>'<div class="settingsRow"><div class="settingsRowInfo"><label for="rag-'+name+'">'+title+'</label><p class="settingsFieldHint">'+description+'</p></div><div class="settingsRowControl"><input id="rag-'+name+'" name="'+name+'" type="'+type+'" '+attributes+' value="'+esc(cfg[name])+'" required></div></div>';
    section.innerHTML=
     '<form id="folderRagSettings" class="settingsForm"><div class="settingsCardGrid"><div class="settingsGroup"><h3>Search and answers</h3>'+
     field('answerModel','Answer model','Local model used to answer questions.','text')+
     field('retrievalLimit','Search results per answer','Retrieve 1 to 30 passages per answer. More passages add context but may introduce irrelevant results.','number','min="1" max="30" step="1"')+
     field('similarityThreshold','Match threshold','From 0 to 1. Higher thresholds exclude weaker matches but can miss relevant passages.','number','min="0" max="1" step="0.01"')+'</div>'+
     '<div class="settingsCardStack"><div class="settingsGroup"><h3>Refresh schedule</h3><div class="settingsRow"><div class="settingsRowInfo"><label for="rag-enabled">Daily refresh</label><p class="settingsFieldHint">Keep indexes up to date automatically.</p></div><div class="settingsRowControl"><label class="settingsSwitch"><input id="rag-enabled" name="enabled" type="checkbox" '+(cfg.enabled?'checked':'')+'>Enabled</label></div></div>'+
     field('dailyTime','Refresh time','UAE time (UTC+4). Runs only while daily refresh is enabled.','time')+'</div>'+
     '<section class="settingsGroup"><h3>Indexing options</h3><p class="muted">Changes here rebuild project indexes. Original files are preserved.</p>'+
     field('embeddingModel','Embedding model','Local model used to compare document passages.','text')+
     field('chunkSize','Passage size','Amount of text included in each indexed passage.','number','min="200" max="20000" step="1"')+
     field('chunkOverlap','Passage overlap (%)','Shared text between adjacent passages.','number','min="0" max="50" step="1"')+'<div class="settingsRow rebuildRow"><div class="settingsRowInfo"><h4>Rebuild search indexes</h4><p class="settingsFieldHint">Recreate all project indexes from their source files.</p></div><div class="settingsRowControl"><button type="button" id="folderRagRebuild">Rebuild indexes</button></div></div></section></div></div>'+
     '<footer class="settingsSaveBar"><button type="button" data-discard>Discard</button><button class="primary" type="submit">Save changes</button></footer></form>'+
     '<p id="folderRagMessage" class="settingsFeedback" role="status"></p>';

    const card=section.querySelector('.settingsGroup'),bar=section.querySelector('.settingsSaveBar');
    bar.prepend(card.querySelector('h3'));
    card.prepend(bar);
    window.AutoPMDesign?.positionSave?.(section);
    const form=section.querySelector('form'),message=section.querySelector('#folderRagMessage');
    form.querySelector('[data-discard]').onclick=()=>renderSettings(host);
    for(const field of form.querySelectorAll('input')){
     const hint=field.closest('.settingsRow')?.querySelector('.settingsFieldHint');
     if(hint){hint.id=field.id+'-help';field.setAttribute('aria-describedby',hint.id);}
    }
    form.oninput=()=>form.dataset.dirty='true';
    const save=async rebuild=>{if(form.inert)return;form.inert=true;try{const body={};for(const [key,value] of new FormData(form))body[key]=['chunkSize','chunkOverlap','retrievalLimit','similarityThreshold'].includes(key)?Number(value):value;body.enabled=form.elements.enabled.checked;const changed=['embeddingModel','chunkSize','chunkOverlap'].some(k=>body[k]!==cfg[k]);if(rebuild||changed){if(!confirm('Rebuild all project indexes? This may take time and affect all projects. Original source files are preserved.'))return;body.confirm=true;if(rebuild)body.action='rebuild';}const result=await api('settings',body);if(result.requiresSecondConfirmation){if(prompt(result.warning+'\nType REBUILD ALL PROJECTS to start.')!=='REBUILD ALL PROJECTS'){message.textContent='Rebuild cancelled. Settings unchanged.';return;}await api('settings',{action:'confirm-rebuild',token:result.token,confirmation:'REBUILD ALL PROJECTS'});form.removeAttribute('data-dirty');message.textContent='Rebuild queued for all projects. Follow progress in each project’s Chat settings.';}else{Object.assign(cfg,body);form.removeAttribute('data-dirty');message.textContent='Settings saved.';}}catch(e){message.textContent=e.message;}finally{form.inert=false;}};
    form.onsubmit=e=>{e.preventDefault();void save(false);};section.querySelector('#folderRagRebuild').onclick=()=>save(true);return;
  }catch(e){if(live()){const retry=document.createElement('button');retry.textContent='Retry';retry.onclick=()=>renderSettings(host);section.replaceChildren('Could not load settings. '+e.message,retry);}}
 }
 async function renderEnterprise(host){
  host.innerHTML='<div class="projectChat enterpriseChat"><p role="status">Loading projects…</p></div>';
  const chat=host.firstElementChild,live=()=>chat.isConnected;
  try{
   const {projects}=await api('projects');if(!live())return;
   const icon=paths=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths+'</svg>';
   chat.innerHTML='<div class="chatActions"><button type="button" id="enterpriseReset">New Chat</button><button type="button" id="enterpriseHistory">Conversation History</button></div><div class="enterpriseTranscript" id="transcript" role="log" aria-label="Enterprise conversation" tabindex="0"><div class="blankChat">What would you like to know across your projects?</div></div><p id="enterpriseStatus" role="status" aria-live="polite"></p><form class="chatBar"><div class="composeRow"><textarea required maxlength="4000" rows="1" aria-label="Message enterprise assistant" placeholder="Ask across your projects…"></textarea><button type="button" id="enterpriseSettings" aria-label="Enterprise chat settings" title="Enterprise chat settings" aria-haspopup="dialog">'+icon('<path d="M4 6h7m4 0h5M4 12h2m4 0h10M4 18h9m4 0h3"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>')+'</button><button type="submit" class="sendChat" aria-label="Send message" title="Send message">'+icon('<path d="M12 19V5m-6 6 6-6 6 6"/>')+'</button></div></form><dialog class="enterpriseSettingsPanel" aria-labelledby="enterpriseSettingsTitle"><header class="enterpriseDrawerHeader"><div><h2 id="enterpriseSettingsTitle">Chat settings</h2><p>Choose the projects your assistant can use.</p></div><button type="button" id="enterpriseClose" aria-label="Close chat settings">✕</button></header><div class="enterpriseDrawerBody"><div class="enterpriseScopeHeading"><h3>Projects</h3><span id="enterpriseProjectCount" role="status"></span></div><label class="enterpriseSearchLabel" for="enterpriseProjectSearch">Find a project</label><input id="enterpriseProjectSearch" type="search" placeholder="Search project names" autocomplete="off"><div class="enterpriseScopeActions"><button type="button" id="enterpriseSelectAll">Select all</button><button type="button" id="enterpriseClearAll">Clear all</button></div><fieldset class="enterpriseProjectList"><legend class="enterpriseSearchLabel">Projects included in this chat</legend>'+projects.map(p=>'<label class="enterpriseProjectOption"><input type="checkbox" value="'+esc(p.id)+'" checked><span>'+esc(p.name)+'</span></label>').join('')+'</fieldset><p id="enterpriseProjectEmpty" hidden>No projects match your search.</p></div><footer class="enterpriseDrawerFooter"><p>Changing the project selection starts a new conversation.</p><button type="button" class="primary" id="enterpriseApply">Apply settings</button></footer></dialog>';
   const transcript=chat.querySelector('.enterpriseTranscript'),form=chat.querySelector('form'),input=form.querySelector('textarea'),send=form.querySelector('[type="submit"]'),status=chat.querySelector('#enterpriseStatus'),drawer=chat.querySelector('dialog'),settings=chat.querySelector('#enterpriseSettings'),resetButton=chat.querySelector('#enterpriseReset');
   let conversationId,busy=false;
   let applied=projects.map(p=>p.id);
   const selected=()=>applied;
   const projectChecks=[...drawer.querySelectorAll('input[type=checkbox]')];
   const updateCount=()=>{chat.querySelector('#enterpriseProjectCount').textContent=projectChecks.filter(c=>c.checked).length+' of '+projects.length+' selected';chat.querySelector('#enterpriseApply').disabled=busy||!projectChecks.some(c=>c.checked);};
   const suggestions=()=>globalThis.AutoPMDesign?.startChat(chat,input,false,true);
   suggestions();
   const reset=()=>{conversationId=undefined;window.history.replaceState(null,'','#enterprise-search');input.value='';transcript.innerHTML='<div class="blankChat">What would you like to know across your projects?</div>';suggestions();status.textContent='';};
   const scopeStatus=()=>{send.disabled=busy||!selected().length;input.disabled=!selected().length;if(!selected().length)status.textContent=projects.length?'Select at least one project in chat settings.':'No accessible projects are available.';else if(!busy)status.textContent='';};
   settings.onclick=()=>{projectChecks.forEach(c=>c.checked=applied.includes(c.value));updateCount();drawer.showModal();};
   chat.querySelector('#enterpriseClose').onclick=()=>drawer.close();drawer.addEventListener('close',()=>settings.focus());
   projectChecks.forEach(c=>c.onchange=updateCount);
   chat.querySelector('#enterpriseSelectAll').onclick=()=>{projectChecks.forEach(c=>c.checked=true);updateCount();};
   chat.querySelector('#enterpriseClearAll').onclick=()=>{projectChecks.forEach(c=>c.checked=false);updateCount();};
   chat.querySelector('#enterpriseProjectSearch').oninput=event=>{const term=event.target.value.trim().toLocaleLowerCase();let visible=0;projectChecks.forEach(c=>{c.closest('label').hidden=!c.closest('label').textContent.toLocaleLowerCase().includes(term);if(!c.closest('label').hidden)visible++;});chat.querySelector('#enterpriseProjectEmpty').hidden=visible>0;};
   chat.querySelector('#enterpriseApply').onclick=()=>{const next=projectChecks.filter(c=>c.checked).map(c=>c.value);if(!next.length||busy)return;if(next.join()!==applied.join()){applied=next;reset();scopeStatus();}drawer.close();};
   resetButton.onclick=()=>{reset();scopeStatus();input.focus();};
   const append=(label,text)=>{
    let turn;
    if(typeof chatTurn==='function'){
     const template=document.createElement('template');template.innerHTML=chatTurn({role:label==='You'?'user':'assistant',content:text});turn=template.content.firstElementChild;
    }else{turn=document.createElement('div');turn.className='msg'+(label==='You'?' human':'');const heading=document.createElement('strong');heading.textContent=label;turn.append(heading,document.createTextNode('\n'+text));}
    transcript.append(turn);transcript.scrollTop=transcript.scrollHeight;return turn;
   };
   const addSources=(answer,results)=>{
    if(results?.length){const sources=document.createElement('details');sources.innerHTML='<summary>Sources ('+results.length+')</summary>'+results.map((r,i)=>'<article class="intelligenceResult"><h4>['+(i+1)+'] '+esc(r.title||r.file)+'</h4><p>'+esc(r.projectName)+' · '+esc(r.source||'')+'</p><p>'+esc(r.excerpt)+'</p>'+(r.url&&/^(https?:\/\/|\/(?!\/))/.test(r.url)?'<a href="'+esc(r.url)+'" target="_blank" rel="noopener noreferrer">Original source</a>':'')+'</article>').join('');answer.append(sources);}
   };
   const historyDialog=document.createElement('dialog');historyDialog.className='enterpriseHistoryDialog';historyDialog.setAttribute('aria-labelledby','enterpriseHistoryTitle');
   historyDialog.innerHTML='<header class="historyHead"><h2 id="enterpriseHistoryTitle">Conversation History</h2><button type="button">Close</button></header><div class="enterpriseHistoryList"></div>';
   chat.append(historyDialog);historyDialog.querySelector('header button').onclick=()=>historyDialog.close();historyDialog.addEventListener('close',()=>chat.querySelector('#enterpriseHistory').focus());
   const resumeConversation=async id=>{
    const saved=await api('history?conversationId='+encodeURIComponent(id));if(!live())return;
    reset();conversationId=saved.id;applied=saved.projectIds;projectChecks.forEach(c=>c.checked=applied.includes(c.value));scopeStatus();transcript.textContent='';
    for(const turn of saved.turns){append('You',turn.question);addSources(append('Auto-PM',turn.answer),turn.results);}
    window.history.replaceState(null,'','#enterprise-search/'+encodeURIComponent(saved.id));
    if(historyDialog.open)historyDialog.close();input.focus();transcript.scrollTop=transcript.scrollHeight;
   };
   chat.querySelector('#enterpriseHistory').onclick=async()=>{
    const list=historyDialog.querySelector('.enterpriseHistoryList');list.textContent='Loading conversations…';historyDialog.showModal();
    try{const {conversations}=await api('history');if(!live())return;list.textContent='';if(!conversations.length)list.textContent='Your conversations will appear here after your first reply.';
     for(const entry of conversations){
      const row=document.createElement('div');row.className='historyEntry hasResume enterpriseHistoryEntry';
      const heading=document.createElement('div');heading.className='historyHeading';const title=document.createElement('span');title.className='historyName';title.textContent=entry.title;heading.append(title);
      const meta=document.createElement('small');meta.textContent=new Date(entry.updatedAt).toLocaleString()+' · '+entry.turnCount+' replies';
      const resume=document.createElement('button');resume.type='button';resume.textContent='Resume conversation';resume.title='Resume conversation';
      const error=document.createElement('p');error.setAttribute('role','status');error.hidden=true;
      row.append(heading,meta,resume,error);list.append(row);
      resume.onclick=async()=>{resume.disabled=true;resume.textContent='Opening…';error.hidden=true;try{await resumeConversation(entry.id);}catch(e){error.hidden=false;error.textContent=e.message;}finally{resume.disabled=false;resume.textContent='Resume conversation';}};
     }
    }catch(error){if(live())list.textContent=error.message;}
   };
   form.onsubmit=async event=>{
    event.preventDefault();const question=input.value.trim(),ids=selected();if(busy||!question||!ids.length)return;
    busy=true;scopeStatus();projectChecks.forEach(c=>c.disabled=true);settings.disabled=true;resetButton.disabled=true;chat.querySelector('#enterpriseHistory').disabled=true;
    transcript.querySelector('.blankChat')?.remove();append('You',question);input.value='';status.textContent='Thinking…';
    try{
     const result=await api('ask',{query:question,projectIds:ids,enterprise:true,conversationId});if(!live())return;
     const answer=append('Auto-PM',result.answer||'I could not find sufficient information in the indexed project documents.');
     addSources(answer,result.results);
     conversationId=result.conversationId;if(conversationId)window.history.replaceState(null,'','#enterprise-search/'+encodeURIComponent(conversationId));status.textContent=result.unindexedProjects?.length?'Some selected projects have not been indexed.':'';
    }catch(error){if(live()){append('Auto-PM','Unable to answer: '+error.message);status.textContent='You can send your question again.';input.value=question;}}
    finally{busy=false;if(live()){projectChecks.forEach(c=>c.disabled=false);settings.disabled=false;resetButton.disabled=false;chat.querySelector('#enterpriseHistory').disabled=false;send.disabled=!selected().length;input.focus();transcript.scrollTop=transcript.scrollHeight;}}
   };
   input.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();form.requestSubmit();}});
   scopeStatus();
   const linkedConversation=location.hash.split('/')[1];
   if(linkedConversation){try{await resumeConversation(decodeURIComponent(linkedConversation));}catch(error){if(live())status.textContent='Unable to resume conversation: '+error.message;}}
  }catch(error){if(live())chat.textContent=error.message;}
 }
 async function renderIntake(host,projectId,projectScope=false) {
  const query='?projectId='+encodeURIComponent(projectId)+(projectScope?'&scope=project':'');
  const scope=projectScope?{scope:'project'}:{};
  host.innerHTML=`<h3>Source material</h3>
    <form data-intake>
     <label>Upload a document <input name="file" type="file" accept=".md,.txt,.csv,.json,.yaml,.yml,.pdf,.docx,.xlsx,.pptx"></label>
     <label>Saved Project link <select name="saved"><option value="">Choose a saved link</option></select></label>
     <label>Reference URL <input name="url" type="url"></label>
     <label>Document or design connection <select name="connection"><option value="">Choose a verified connection</option></select></label>
     <label>Selected document or frame ID <input name="document" maxlength="200"></label>
     <label><input name="context" type="checkbox" checked> Use as context / RAG</label>
     <button type="submit">Retain source</button>
    </form><form data-bound-source hidden>
     <label>Configured folder or repository <select name="binding"></select></label>
     <label>Subfolder <input name="subfolder" maxlength="500"></label>
     <label><input name="context" type="checkbox" checked> Use folder documents as context / RAG</label>
     <button type="submit">Retain selected material</button>
    </form><p data-source-status role="status"></p><section data-source-list></section>`;
  const form=host.querySelector('[data-intake]'), bound=host.querySelector('[data-bound-source]'), status=host.querySelector('[data-source-status]'), list=host.querySelector('[data-source-list]');
  let destinations=[];
  const action=async(work,label='Working…')=>{
   const controls=[...host.querySelectorAll('button, input, select')].filter(el=>!el.disabled);
   controls.forEach(el=>el.disabled=true);
   status.textContent=label;
   try { const message=await work();if(form.isConnected)await load();status.textContent=message||'Ready.'; }
   catch(error){status.textContent=error.message;}
   finally {controls.forEach(el=>el.disabled=false);}
  };
  const button=(label,handler)=>{
   const el=document.createElement('button');el.type='button';el.textContent=label;el.onclick=handler;return el;
  };
  const link=(text,href)=>{
   const anchor=document.createElement('a');anchor.textContent=text;anchor.href=href;return anchor;
  };
  const selectOptions=(select,items)=>{
   const selected=select.value;
   select.replaceChildren(new Option('Choose a verified connection',''),...items.map(c=>new Option(c.label,c.connectionId)));
   select.value=selected;
  };
  async function load(){
   const {sources,links,connections,bindings,canEdit,parentProjectId}=await api('source-list'+query);
   form.elements.saved.replaceChildren(new Option('Choose a saved link',''),...links.map(item=>new Option(item.label,item.url)));
   selectOptions(form.elements.connection,connections);
   destinations=connections.filter(c=>c.providerId==='docs.outline');
   const selectedBinding=bound.elements.binding.value;
   form.hidden=canEdit===false;
   bound.hidden=canEdit===false||!bindings.length;
   bound.elements.binding.replaceChildren(new Option('Choose a configured source',''),...bindings.map(item=>{
    const option=new Option(item.label,item.id);option.dataset.kind=item.kind;return option;
   }));
   bound.elements.binding.value=selectedBinding;
   list.replaceChildren();
   if(parentProjectId)list.append(link('Manage Project sources','#projects/'+encodeURIComponent(parentProjectId)));
   for(const source of sources){
    const row=document.createElement('article'),title=document.createElement('h4'),detail=document.createElement('p');
    title.textContent=source.name;
    detail.textContent=source.status==='unprocessed'
     ? 'Reference saved. Select a verified document connection or upload a supported export. Repository work continues through the Project repository binding.'
     : source.indexed ? 'Retained and indexed.' : source.indexStatus==='unprocessed' ? 'Retained. No extractable content.' :
       source.context ? 'Retained. Context indexing needs attention.' : 'Retained.';
    if (source.connection) detail.textContent='Connected · '+source.connection.branch+' · '+source.connection.commit.slice(0,12)+
     '. Continue in the Feature’s execution workflow.';
    const inherited=source.projectOwner&&!projectScope;
    if(source.projectOwner)detail.append(' Project source.');
    if(source.retiredAt)detail.textContent='Retired.';
    row.append(title,detail);
    if(source.connection)row.append(link('Open Live Execution','#feature/'+encodeURIComponent(projectId)+'/live-execution'));
    if(source.note){const note=document.createElement('p');note.textContent=source.note;row.append(note);}
    if(source.retiredAt){list.append(row);continue;}
    const inspection=inherited?'?scope=project&projectId='+encodeURIComponent(source.projectOwner):query;
    if(source.original)row.append(link('Download original','/api/folder-rag/source-open'+inspection+'&sourceId='+encodeURIComponent(source.id)));
    if(source.selection.url)row.append(document.createTextNode(' '),link('Open reference',source.selection.url));
    if(inherited||canEdit===false){list.append(row);continue;}
    const args={projectId,...scope,sourceId:source.id};
    row.append(button('Retire source',()=>{
     if(confirm('Retire this source from future context and downloads?'))void action(async()=>{
      await api('source-retire',args);return 'Source retired.';
     });
    }));
    if(source.selection.type==='document'||source.context&&source.original){
     row.append(button(source.selection.type==='document'?'Refresh source':'Retry context indexing',()=>action(async()=>{
      const result=await api('source-refresh',{...args,capture:source.selection.type==='document'});
      return result.message||'Source ready.';
     })));
    }
    if(!projectScope && source.original && /\.(md|txt)$/i.test(source.name) && destinations.length){
     const destination=document.createElement('select'),label=document.createElement('label');
     label.append('Outline destination ',destination);
     selectOptions(destination,destinations);
     const connect=document.createElement('input'),connectLabel=document.createElement('label');
     connect.type='checkbox';connectLabel.append(connect,' Keep destination connected for future publication');
     row.append(label,connectLabel);
     const summary=document.createElement('div');
     row.append(button('Review migration',async()=>{
      summary.replaceChildren();
      if(!destination.value){status.textContent='Choose an Outline destination.';return;}
      const payload={...args,connectionId:destination.value,connect:connect.checked};
      try{
       const preview=await api('source-preview',payload);
       const text=document.createElement('p');
       text.textContent=preview.title+' → '+preview.target.label+' / '+preview.target.collection+
        (preview.target.parent?' / '+preview.target.parent:'')+'. '+preview.omissions;
       summary.append(text,button('Import document',()=>action(async()=>{
        await api('source-migrate',{...payload,confirmation:preview.confirmation});
        return 'Outline confirmed the import.';
       },'Importing into Outline…')));
      }catch(error){status.textContent=error.message;}
     }),summary);
    }
    for(const mapping of Object.values(projectScope?{}:source.migrations||{})){
     const detail=document.createElement('p');
     detail.textContent=mapping.externalId?'Imported to Outline · '+mapping.externalId:'Import awaiting confirmation. Review the same destination and retry.';
     row.append(detail);
     if(mapping.connected&&mapping.externalId){
      const working=document.createElement('select'),label=document.createElement('label');
      const candidates=sources.filter(item=>item.original&&/\.(md|txt)$/i.test(item.name));
      working.replaceChildren(...candidates.map(item=>new Option(item.name,item.id)));
      if(mapping.pendingUpdate)working.value=mapping.pendingUpdate.workingId;
      label.append('Working document ',working);row.append(label);
      const publication=document.createElement('div');
      row.append(button('Review connected publication',async()=>{
       publication.replaceChildren();
       if(!working.value)return;
       const payload={...args,connectionId:mapping.connectionId,workingSourceId:working.value};
       try{
        const preview=await api('source-preview',payload),message=document.createElement('p');
        message.textContent=preview.title+' → '+preview.target.label+' / '+preview.externalId+'. '+preview.omissions;
        publication.append(message,button('Publish update',()=>action(async()=>{
         await api('source-migrate',{...payload,confirmation:preview.confirmation});
         return 'Outline confirmed the connected publication.';
        },'Publishing to Outline…')));
       }catch(error){status.textContent=error.message;}
      }),publication);
     }
    }
    list.append(row);
   }
  }
  bound.onsubmit=event=>{
   event.preventDefault();
   const bindingId=bound.elements.binding.value,kind=bound.elements.binding.selectedOptions[0]?.dataset.kind;
   const subfolder=bound.elements.subfolder.value,context=bound.elements.context.checked;
   if(!bindingId){status.textContent='Choose a configured source.';return;}
   void action(async()=>{
    const result=await api(kind==='git'?'source-repository':'source-add',
     {projectId,...scope,subfolder,context,...(kind==='git'?{bindingId}:{folderBinding:bindingId})});
    return result.message||'Repository snapshot retained. Continue through the existing Feature execution workflow.';
   },'Retaining selected material…');
  };
  form.elements.saved.onchange=()=>{form.elements.url.value=form.elements.saved.value;};
  form.onsubmit=event=>{
   event.preventDefault();
   const file=form.elements.file.files[0],url=form.elements.url.value,connectionId=form.elements.connection.value;
   const externalId=form.elements.document.value,context=form.elements.context.checked;
   if(file&&(url||connectionId)){status.textContent='Choose a file or a reference.';return;}
   if(file?.size>5_000_000){status.textContent='Upload limit is 5 MB.';return;}
   void action(async()=>{
    const body={projectId,...scope,context};
    if(file){
     body.name=file.name;
     body.content=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);
     });
    }else Object.assign(body,{url,connectionId,externalId});
    const source=await api('source-add',body);
    form.reset();
    return source.message||(source.status==='unprocessed'?'Reference saved. A connection or export is needed to process it.':'Source retained.');
   },'Retaining selected material…');
  };
  try { await load(); } catch(error) {
   if(error.status!==404){status.textContent=error.message;return;}
   const label=document.createElement('label'),upload=document.createElement('input');
   upload.type='file';upload.accept=form.elements.file.accept;
   label.append('Upload a project document ',upload);host.replaceChildren(label,status);
   upload.onchange=()=>{
    const file=upload.files[0];
    if(!file)return;
    void action(async()=>{
     if(file.size>5_000_000)throw Error('Upload limit is 5 MB.');
     const content=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);
     });
     await api('upload',{projectId,name:file.name,content});
     upload.value='';return 'Document saved. Refresh project data to include it in answers.';
    },'Uploading document…');
   };
  }
 }
 async function renderProjectTools(host,projectId){
  host.innerHTML='<div class="projectSearchSettings"><h3>Project search</h3><p>Chat answers use indexed information from this project. Refresh after changing project data.</p><button type="button" data-refresh>Refresh project data</button><div data-progress role="status"></div><p data-message role="status"></p></div>';
  const section=host.firstElementChild,live=()=>section.isConnected,refresh=section.querySelector('[data-refresh]'),message=section.querySelector('[data-message]');
  const update=async()=>{try{
   const state=await api('status?projectId='+encodeURIComponent(projectId));if(!live())return;
   const fmt=value=>value?new Date(value).toLocaleString('en-GB',{timeZone:'Asia/Dubai'})+' UAE':'Not yet';
   section.querySelector('[data-progress]').innerHTML='<p>Index: '+esc(state.state||'not built')+' · '+Number(state.indexedFiles||0)+' files</p><dl><dt>Last data refresh</dt><dd>'+esc(fmt(state.lastDataRefresh))+'</dd><dt>Last index refresh</dt><dd>'+esc(fmt(state.lastRagRefresh))+'</dd><dt>Next scheduled refresh</dt><dd>'+esc(fmt(state.nextScheduled))+'</dd></dl>'+(state.error?'<p>'+esc(state.error)+'</p>':'');refresh.disabled=!!state.running;
  }catch(error){if(live())message.textContent=error.message;}};
  refresh.onclick=async()=>{refresh.disabled=true;try{await api('refresh',{projectId});if(!live())return;message.textContent='Project refresh queued.';await update();}catch(error){if(live()){message.textContent=error.message;refresh.disabled=false;}}};
  const intake=document.createElement('section');
  section.append(intake);
  void renderIntake(intake,projectId);
  await update();if(!live())return;const timer=null;
 }
 async function render({host,projectId,admin=false}){
  if(admin)return renderSettings(host);
  if(projectId){location.hash='#feature/'+encodeURIComponent(projectId)+'/chat';return;}
  return renderEnterprise(host);
 }
 window.AutoPMFolderRag={renderSettings,renderProjectTools,renderProjectSources:(host,id)=>renderIntake(host,id,true)};
 window.AutoPMIntelligence={...window.AutoPMIntelligence,render};
})();

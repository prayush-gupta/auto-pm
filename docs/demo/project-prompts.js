/* Project prompt drafts are saved independently from the model settings form. */

window.projectPrompts=(()=>{

 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

 async function request(path,body){const response=await fetch('/api/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const result=await response.json();if(!response.ok)throw Object.assign(Error(result.error||'Prompt request failed.'),{code:result.code});return result;}

 function openDetails(project,role){
  const details=project.agentPromptDetails?.[role];if(!details)return;
  document.getElementById('projectPromptEditor')?.remove();
  const dialog=document.createElement('dialog');dialog.id='projectPromptEditor';dialog.className='projectPromptEditor';
  dialog.setAttribute('aria-label',details.name+' prompt');
  dialog.innerHTML='<header><h2>'+esc(details.name)+'</h2><button type="button" data-close aria-label="Close prompt details">×</button></header><div class="promptEditorScroll"><section><h3>When it runs</h3><p>'+esc(details.stage)+'</p><h3>Input</h3><p>'+esc(details.input)+'</p><h3>Active default prompt</h3><textarea rows="18" readonly aria-label="Active default prompt">'+esc(details.prompt)+'</textarea><p>Prompt editing is disabled in this deployment. Model assignments can be changed in Agent models.</p></section></div>';
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());document.body.append(dialog);dialog.showModal();
 }
 async function open(project,role,options={}){

  document.getElementById('projectPromptEditor')?.remove();

  const dialog=document.createElement('dialog');dialog.id='projectPromptEditor';dialog.className='projectPromptEditor';dialog.setAttribute('aria-labelledby','promptEditorTitle');

  dialog.innerHTML='<header><div><h2 id="promptEditorTitle">Edit prompts</h2><p>'+esc(project.name)+'</p></div><button type="button" data-close aria-label="Close prompt editor">×</button></header><div data-content><p role="status">Loading prompts…</p></div>';

  document.body.append(dialog);dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove());dialog.showModal();

  const content=dialog.querySelector('[data-content]');let items=[],selected=null,dirty=false,busy=false,scope=options.scope||'project',systemAdmin=false,executionEnabled=false;const previewIds={};
  if(scope==='system')dialog.querySelector('header p').textContent='Platform defaults · Test context: '+project.name;

  dialog.addEventListener('cancel',event=>{if(busy||dirty&&!window.confirm('Close without saving these instructions?'))event.preventDefault();});

  dialog.querySelector('[data-close]').onclick=()=>{if(!busy&&(!dirty||window.confirm('Close without saving these instructions?')))dialog.close();};

  const base='features/'+project.id+'/prompts';

  const status=text=>{const el=content.querySelector('[data-status]');if(el)el.textContent=text;};

  function render(){

   const p=selected;dirty=false;

   const enabled=p.executionEnabled??executionEnabled;

   const hasDraft=Boolean(p.draftRevision),passed=p.latestTest?.status==='passed';

   content.innerHTML=`${items.length>1?'<nav class="promptSections" aria-label="Prompt sections">'+items.map(item=>'<button type="button" data-prompt-section="'+esc(item.key)+'" aria-pressed="'+(item.key===p.key)+'">'+esc(item.name)+'</button>').join('')+'</nav>':''}<div class="promptEditorScroll">
    <section class="promptSelection"><h3>${esc(p.name)}</h3><p class="promptDescription">${esc(p.description)}</p><div class="promptRevision"><span class="promptState" data-state="${hasDraft?'draft':'active'}">${hasDraft?'Draft':p.origin==='project'?'Project instructions':'System default'}</span></div></section>
    ${p.withdrawal?'<p class="promptNotice" role="alert">'+esc(p.withdrawal.reason||'This prompt needs an update.')+' Deadline: '+esc(new Date(p.withdrawal.deadline).toISOString())+'</p>':''}

    ${!enabled?'<p class="promptNotice">You can save a draft. Activation is not available for this agent yet.</p>':''}

    <section class="promptWriting"><div class="promptWritingHeading"><label for="promptInstructions">Instructions</label><span data-count></span></div><textarea id="promptInstructions" data-instructions spellcheck="false" maxlength="${p.maxChars}" ${!p.canEdit?'readonly':''}>${esc(p.instructions??p.defaultInstructions)}</textarea><p class="promptHelp">Describe how this agent should work. Project context and required output rules are included automatically.</p></section>

    ${p.key.startsWith('groom.')?'<label class="promptPreviewTarget">Story to test<input data-work-package type="number" min="1" placeholder="Work package ID" value="'+esc(previewIds[p.key]||'')+'"></label>':''}

    ${!p.canTest&&p.canEdit&&p.selfApproval?.eligible&&!p.selfApproval?.enabled?'<div class="promptNotice"><p>Testing needs an approver. As a project administrator, you can allow yourself to test and activate these instructions.</p><button data-action="self-approval">Allow me to test and activate</button></div>':!p.canTest&&p.canEdit?'<p class="promptNotice">An authorized tester needs to test this draft before you can activate it.</p>':''}
    <details class="promptMore"><summary>History and reset</summary><div class="promptMoreContent">
     <div class="promptOption"><div><strong>Previous versions</strong><p>Read an earlier version or bring it back as a draft.</p></div><button data-action="history" ${!p.canEdit?'disabled':''}>View history</button></div>
     <div data-history hidden></div>
     <div class="promptOption"><div><strong>Restore the default</strong><p>Remove this project’s custom instructions and use Auto-PM’s default.</p></div><button data-action="reset" ${!p.canEdit||!p.activeRevision?'disabled':''}>Restore default</button></div>
     <details data-result-details hidden><summary>Test details</summary><pre data-result hidden></pre></details>
    </div></details>
   </div><footer class="promptEditorFooter"><p data-status role="status" aria-live="polite">${!p.canEdit?'You have read-only access.':hasDraft?(passed?'Tests passed. This draft is ready to activate.':'Save your changes, then run tests before activating.'):'Edit the instructions to create a project draft.'}</p><div class="promptActions"><button data-action="save" ${!p.canEdit?'disabled':''}>Save draft</button><button data-action="test" ${!p.canTest?'disabled':''}>Run tests</button><button class="promptActivate" data-action="activate" ${!p.canActivate||!hasDraft?'disabled':''}>Activate</button></div></footer>`;

   const textarea=content.querySelector('[data-instructions]'),count=content.querySelector('[data-count]');

   const previewField=content.querySelector('[data-work-package]');if(previewField)previewField.oninput=event=>{previewIds[p.key]=event.target.value;};

   const update=()=>{count.textContent=textarea.value.length.toLocaleString()+' / '+Number(p.maxChars).toLocaleString();};update();textarea.oninput=()=>{dirty=true;update();status('Unsaved changes');};

   content.querySelectorAll('[data-prompt-section]').forEach(button=>button.onclick=()=>{
    const key=button.dataset.promptSection;if(key===p.key)return;
    if(dirty&&!window.confirm('Switch prompts without saving?'))return;
    selected=items.find(item=>item.key===key);render();
    content.querySelectorAll('[data-prompt-section]').forEach(next=>{if(next.dataset.promptSection===key){next.focus();next.scrollIntoView({block:'nearest',inline:'nearest'});}});
   });
   content.querySelectorAll('[data-action]').forEach(button=>button.onclick=()=>void perform(button.dataset.action));

  }

  async function load(key){const data=await request(base+'?role='+encodeURIComponent(role)+'&scope='+scope);items=data.prompts;systemAdmin=data.systemAdmin;executionEnabled=data.executionEnabled;if(!items.length){content.innerHTML='<p>This agent’s prompts have not yet been migrated. Its current instructions remain managed by the existing workflow.</p>';return;}selected=items.find(x=>x.key===key)||items[0];render();}

  async function perform(action){if(busy)return;const p=selected;
   if(action==='reset'&&!window.confirm('Restore Auto-PM defaults for this prompt? This removes the active custom instructions for this project.'))return;

   if(dirty&&action!=='save'&&action!=='tester'){status('Save the draft before previewing, testing or activating.');return;}

   busy=true;const controls=[...content.querySelectorAll('button,select,textarea,input')].map(b=>[b,b.disabled]);controls.forEach(([b])=>b.disabled=true);status(action==='test'?'Running the fixed suite and project preview. No project artifacts will be published…':'Working…');

   try{

    const route=scope==='system'&&['save','activate','history'].includes(action)?'settings/prompt-defaults/'+p.key+'/'+action:base+'/'+p.key+'/'+action;

    let result;if(action==='history'||action==='operations')result=await request(route);

    else if(action==='self-approval')result=await request(route,{enabled:true});

    else if(action==='qualify')result=await request('settings/prompt-baselines',{key:p.key,test_id:p.latestTest.id,fingerprint:p.latestTest.fingerprint,project_id:project.id});

    else result=await request(route,{expectedVersion:p.version,revision:p.candidateRevision??0,scope:p.candidateScope,workPackageId:previewIds[p.key]?Number(previewIds[p.key]):undefined,systemRevision:action==='inherit'?(content.querySelector('[data-system-revision]').value?Number(content.querySelector('[data-system-revision]').value):null):undefined,instructions:action==='save'?content.querySelector('[data-instructions]').value:undefined,actor:action==='tester'?content.querySelector('[data-tester]').value:undefined});

    if(['save','activate','reset','tester','inherit','move','self-approval'].includes(action)){await load(p.key);status(result.message||(action==='save'?'Draft saved. Run tests before activating.':action==='activate'?'Activated for new operations.':action==='reset'?'Project override removed.':action==='inherit'?'Inheritance updated; new configurations require compatible qualification.':action==='self-approval'?'Approval policy updated.':'Tester assigned.'));}

    else if(action==='test'){

     await load(p.key);const output=content.querySelector('[data-result]');output.hidden=false;content.querySelector('[data-result-details]').hidden=false;output.textContent=JSON.stringify(result,null,2);status('Tests passed. Activate this draft when ready.');

    }else if(action==='history'){

     const target=content.querySelector('[data-history]');target.hidden=false;target.replaceChildren();

     if(!result.revisions.length)target.textContent='No saved revisions yet.';

     for(const revision of result.revisions){const row=document.createElement('details'),title=document.createElement('summary');title.textContent='Revision '+revision.revision+' · '+revision.author+(revision.purged_at?' · Text purged':'');row.append(title);

      if(!revision.instructions){const label=document.createElement('p');label.textContent='Exact replay and rollback are unavailable because this revision’s text was purged.';row.append(label);}

      else {const text=document.createElement('pre');text.textContent=revision.instructions;row.append(text);const restore=document.createElement('button');restore.type='button';restore.textContent='Restore as draft';restore.onclick=async()=>{restore.disabled=true;try{await request(scope==='system'?'settings/prompt-defaults/'+p.key+'/save':base+'/'+p.key+'/save',{instructions:revision.instructions,expectedVersion:p.version});await load(p.key);status('Retained instructions restored as a new draft. Independent testing is required before activation.');}catch(error){status(error.message);restore.disabled=false;}};row.append(restore);}target.append(row);

     }status('History is restricted to current prompt administrators.');

    }else if(action==='operations'){

     const target=content.querySelector('[data-operations]');target.hidden=false;target.replaceChildren();

     if(!result.operations.length)target.textContent='No operations have used this prompt yet.';

     for(const op of result.operations){const row=document.createElement('section'),label=document.createElement('p');label.textContent=op.state+(op.error_code?' · '+op.error_code.replaceAll('_',' ').toLowerCase():'')+' · '+new Date(op.created_at).toLocaleString();row.append(label);

      if(p.canEdit&&!op.successor_id&&!op.operation_id.startsWith('plan-configuration:')){const restart=document.createElement('button');restart.type='button';restart.textContent='Restart with current configuration';restart.onclick=async()=>{restart.disabled=true;try{const next=await request(base+'/'+p.key+'/restart',{operationId:op.operation_id});status(next.message);}catch(error){status(error.message);restart.disabled=false;}};row.append(restart);}target.append(row);

     }status('Configuration changes never silently replace a running operation’s snapshot.');

    }else {const output=content.querySelector('[data-result]');output.hidden=false;content.querySelector('[data-result-details]').hidden=false;output.textContent=JSON.stringify(result,null,2);status(action==='test'?'Suite passed. Activate this revision under the current approval policy.':'Loaded.');}

   }catch(error){status(error.message);

    if(error.code==='PROMPT_CONFLICT'){

     try{

      const latest=await request(base+'?role='+encodeURIComponent(role)+'&scope='+scope),current=latest.prompts.find(item=>item.key===p.key);

      if(current){

       content.querySelector('[data-conflict]')?.remove();

       const comparison=document.createElement('section');comparison.dataset.conflict='';

       const heading=document.createElement('h3');heading.textContent='Latest saved instructions · version '+current.version;

       const text=document.createElement('pre');text.textContent=current.instructions??current.defaultInstructions;

       const retry=document.createElement('button');retry.type='button';retry.textContent='Keep my edits and save against this version';

       retry.onclick=()=>{p.version=current.version;comparison.remove();status('Your edits are preserved. Review them and select Save draft to create the next revision.');};

       comparison.append(heading,text,retry);content.querySelector('[data-instructions]').after(comparison);

      }

     }catch{status(error.message+' Your edits are preserved. The latest version could not be loaded; retry when access is restored.');}

    }

   }

   finally{busy=false;controls.forEach(([b,disabled])=>{if(b.isConnected)b.disabled=disabled;});}

  }

  try{await load(options.key);}catch(error){content.innerHTML='<p role="alert">'+esc(error.message)+'</p>';}

 }

  function modelChanged(container,role){const notice=container.querySelector('[data-prompt-model-notice="'+role+'"]');if(notice){notice.hidden=false;notice.textContent='This change requires prompt revalidation. Affected prompts: '+(role==='groom'?'Story grooming, Epic grooming, Technical task planning.':'this agent’s migrated prompts.')+' Save the model settings first. ';const button=document.createElement('button');button.type='button';button.textContent='Run revalidation now';button.onclick=()=>container.querySelector('#prompt-edit-'+role)?.click();notice.append(button);}}

 async function openSystem(role='assistant'){
  document.getElementById('platformPromptEditor')?.remove();
  const dialog=document.createElement('dialog');dialog.id='platformPromptEditor';dialog.className='projectPromptEditor';dialog.setAttribute('aria-label','Platform chat prompts');
  dialog.innerHTML='<header><h2>Platform chat prompts</h2><button type="button" data-close>Close</button></header><div class="promptEditorScroll" data-content><p role="status">Loading platform prompts…</p></div>';
  document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove());dialog.querySelector('[data-close]').onclick=()=>dialog.close();dialog.showModal();
  const content=dialog.querySelector('[data-content]');let dirty=false;
  dialog.addEventListener('cancel',event=>{if(dirty&&!window.confirm('Close without saving these instructions?'))event.preventDefault();});
  dialog.querySelector('[data-close]').onclick=()=>{if(!dirty||window.confirm('Close without saving these instructions?'))dialog.close();};
  try{
   const data=await request('settings/prompt-defaults');
   let selected=data.prompts.find(p=>p.role===role)||data.prompts[0];
   function render(){
    const p=selected;dirty=false;
    content.innerHTML='<p>These defaults apply to projects that inherit them. Each task has its own prompt; the Chat model is shared across tasks.</p><label>Prompt<select data-prompt>'+data.prompts.map(item=>'<option value="'+esc(item.key)+'">'+esc(item.name)+'</option>').join('')+'</select></label><label>Instructions<textarea data-instructions maxlength="'+p.maxChars+'" rows="14">'+esc(p.instructions)+'</textarea></label><details><summary>Active instructions and required rules</summary><h3>Active instructions</h3><pre>'+esc(p.activeInstructions)+'</pre><h3>Required rules</h3><pre>'+esc(p.rules)+'</pre></details><p>Save a draft, then choose a project for testing and activation. Its context is used for tests; the draft remains a platform default.</p><label>Project for testing<select data-project><option value="">Choose a project</option></select></label><p data-status role="status"></p><footer class="promptActions"><button type="button" data-save>Save platform draft</button><button type="button" data-test>Open testing and activation</button></footer>';
    content.querySelector('[data-prompt]').value=p.key;
    if(data.mode==='runtime'){
     content.querySelector(':scope > p').textContent='These are the instructions currently used for project chat. Saved changes apply to new answers across projects.';
     const testing=content.querySelector('[data-project]').closest('label');testing.previousElementSibling.remove();testing.remove();
     content.querySelector('[data-test]').remove();
     content.querySelector('[data-save]').textContent='Save chat prompt';
    }
    content.querySelector('[data-prompt]').onchange=event=>{if(dirty&&!window.confirm('Switch prompts without saving?')){event.target.value=p.key;return;}selected=data.prompts.find(item=>item.key===event.target.value);render();};
    const text=content.querySelector('[data-instructions]'),status=content.querySelector('[data-status]');text.oninput=()=>{dirty=true;status.textContent='Unsaved changes';};
    content.querySelector('[data-save]').onclick=async event=>{
     event.target.disabled=true;
     try{const result=data.mode==='runtime'?await request('settings?cached=1',{action:'runtime',runtime:{chatPrompt:text.value}}):await request('settings/prompt-defaults/'+p.key+'/save',{instructions:text.value,expectedVersion:p.version});p.version=result.version;p.instructions=text.value;dirty=false;status.textContent=data.mode==='runtime'?'Chat prompt saved. New answers use these instructions.':'Platform draft saved. Test it before activation.';}catch(error){status.textContent=error.message;}finally{event.target.disabled=false;}
    };
    const select=content.querySelector('[data-project]');let projects=[];
    if(data.mode!=='runtime')void request('projects').then(rows=>{projects=rows;select.innerHTML='<option value="">Choose a project</option>'+rows.map(project=>'<option value="'+esc(project.id)+'">'+esc(project.name)+'</option>').join('');}).catch(error=>{status.textContent='Test projects could not be loaded. '+error.message;});
    const test=content.querySelector('[data-test]');if(test)test.onclick=()=>{if(dirty){status.textContent='Save your draft before opening tests.';return;}const project=projects.find(item=>item.id===select.value);if(!project){status.textContent='Choose a project for testing.';return;}dialog.close();void open(project,p.role,{scope:'system',key:p.key});};
   }
   render();
  }catch(error){content.innerHTML='<p role="alert">'+esc(error.message)+'</p>';}
 }
 return {open,openSystem,openDetails,modelChanged};

})();


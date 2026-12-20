(() => {
 const path = 'tool-setup';
 const settings = '/#settings/integrations/docs/1';
 const active = status => ['queued', 'running', 'needs_reconciliation'].includes(status);
 const running = status => ['queued', 'running'].includes(status);
 const label = value => String(value || 'unknown').replaceAll('_', ' ');
 const bytes = value => value == null ? 'Unknown' : (value / 1024 ** 3).toFixed(1) + ' GiB';
 const node = (tag, content, attributes = {}) => {
  const element = document.createElement(tag);
  Object.assign(element, attributes);
  if (content != null) element.append(content);
  return element;
 };
 const link = (href, title) => node('a', title, href.startsWith('http:') ? {href,target:'_blank',rel:'noopener noreferrer'} : {href});
 const field = (title, input) => {
  const element = node('label', title);
  element.append(input);
  return element;
 };
 const button = (title, onclick) => node('button', title, {type:'button', onclick});
 const read = key => JSON.parse(sessionStorage.getItem(key) || 'null');
 const write = (key, value) => sessionStorage.setItem(key, JSON.stringify(value));

 // Keep only non-secret setup inputs. Persist before sending so a reload can replay
 // an uncertain write even when the server has already advanced its revision.
 function ledger(key) {
  return async (api, endpoint, input, replay = false) => {
   const entries = read(key) || {};
   const previous = entries[endpoint];
   const sameInput = JSON.stringify(previous?.input) === JSON.stringify(input);
   const operation = previous && (sameInput || replay) ? previous : {
    input, requestKey: crypto.randomUUID()
   };
   entries[endpoint] = operation;
   write(key, entries);
   const clear = job => {
    const latest = read(key) || {};
    if (latest[endpoint]?.requestKey === operation.requestKey) delete latest[endpoint];
    if (job?.jobId) latest.jobs = [...new Set([...(latest.jobs || []), job.jobId])];
    write(key, latest);
   };
   try {
    const result = await api(endpoint, {...operation.input, requestKey:operation.requestKey});
    clear(result);
    return result;
   } catch (error) {
    // Network errors, invalid responses, and server/retryable errors can arrive after commit.
    if (error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status)
        && !error.retryable && error.code !== 'INVALID_API_RESPONSE') clear(error);
    throw error;
   }
  };
 }

 function owner(host, api, signedIn, showSignIn) {
  let ownerAttempt;
  const form = node('form', null, {className:'settingsPage', method:'post'});
  const workspace = node('input',null,{required:true,maxLength:100,placeholder:'Workspace name'});
  const login = node('input', null, {required:true, pattern:'[a-zA-Z0-9._@\\-]{2,80}', autocomplete:'username'});
  const password = node('input', null, {required:true,minLength:12,maxLength:1024,placeholder:'At least 12 characters', type:'password', autocomplete:'new-password'});
  const submit = node('button', 'Create account and sign in', {type:'submit'});
  const status = node('p');
  status.setAttribute('role', 'status');
  form.classList.add('setupOwner');
  form.append(node('small', 'Workspace owner'), node('h2', 'Welcome to Auto-PM'),
   node('p', 'Create the first administrator account to manage this workspace and its tools.'),
   field('Workspace name',workspace),field('Login', login), field('Password', password), submit, status);
  form.oninput = () => { ownerAttempt = undefined; };
  form.onsubmit = async event => {
   event.preventDefault();
   const credentials = {login:login.value.trim(), password:password.value};
   const requestKey = ownerAttempt ||= crypto.randomUUID();
   submit.disabled = login.disabled = password.disabled = true;
   let created = false;
   try {
    try {
     const result = await api('setup/owner', {requestKey,workspaceName:workspace.value.trim(), ...credentials});
     created = result.created === true && result.signInRequired === true;
     if (!created) throw Error('Owner creation returned an unexpected response.');
    } catch (error) {
     const state = await api('setup/status').catch(() => null);
     if (state?.firstOwnerRequired === false) {
      ownerAttempt = undefined;
      showSignIn('Owner setup is complete. Sign in with your Auto-PM account.');
      return;
     }
     throw error;
    }
    ownerAttempt = undefined;
    if (!form.isConnected) return;
    await api('login', credentials);
    if (form.isConnected) await signedIn();
   } catch (error) {
    if (created) showSignIn('Account created. Sign in with your new Auto-PM account.');
    else status.textContent = error.message;
   } finally {
    if (created) password.value = '';
    submit.disabled = login.disabled = password.disabled = false;
   }
  };
  const shell=frame(['Welcome','Setup preference','Services','System readiness','Local models','Review','Installation','Verification','Complete'],'Welcome');
  shell.main.append(form);
  host.replaceChildren(shell.page);
 }

 let disposeCurrent;
 function dispose() {
  disposeCurrent?.();
  disposeCurrent = null;
 }
 function frame(steps,step,exit){
  const page=node('section',null,{className:'guidedFlow'});
  const top=node('div','Auto-PM',{className:'gfTop'});
  if(exit)top.append(button('Save and exit',exit));
  const rail=node('ol',null,{className:'gfRail'});
  rail.setAttribute('aria-label','Setup progress');
  steps.forEach((title,i)=>{
   const item=node('li');
   if(step===title)item.setAttribute('aria-current','step');
   item.append(node('span',i<steps.indexOf(step)?'✓':String(i+1)),title);
   rail.append(item);
  });
  const main=node('div',null,{className:'gfMain'});
  page.append(top,rail,main);
  return {page,main};
 }

 function mount(host, {api, initial, onboarding, user, toolIds, guided, rootIds,onExit}) {
  dispose();
  let state = initial;
  const scope = 'autopm.tool-setup.' + JSON.stringify([state.scopeId, state.workspaceId, user]) + (rootIds ? '.' + rootIds.join('.') : '');
  const scoped = rootIds ? {rootIds} : {};
  const embeddingOnly = rootIds?.includes('indexer');
  const journey=Boolean((guided||onboarding)&&state.canManage);
  const draftKey = scope + '.draft';
  const operationsKey = scope + '.operations';
  const mutate = ledger(operationsKey);
  const selections = () => toolIds || state.selections.length || state.revision !== 0 ? state.selections :
   state.tools.filter(tool => !tool.core && tool.recommended && tool.supportedModes.includes('self_host'))
    .map(tool => ({toolId:tool.id, mode:'self_host', connectionId:null}));
  const fromServer = () => ({
   selections:structuredClone(selections()),
   selectedModels:structuredClone(state.models.selected),
   reportedHardware:state.reportedHardware
  });
  const savedDraft = state.canManage ? read(draftKey) : null;
  let draft = savedDraft?.input || fromServer();
  let revision = savedDraft?.revision ?? state.revision;
  let dirty = Boolean(savedDraft) || state.canManage && selections().length > 0 && !state.selections.length;
  for (const choice of draft.selections.filter(item => item.mode === 'connect')) {
   const connected = state.selections.find(item => item.toolId === choice.toolId && item.mode === 'connect');
   if (!choice.connectionId && connected?.connectionId) choice.connectionId = connected.connectionId;
  }
  let busy = false;
  let stopped = false;
  let timer;
  let operationVersion = 0;
  const jobs = new Map();
  const page = node('section', null, {className:'settingsPage'});
  page.dataset.toolSetup = '';
  const status = node('p');
  status.setAttribute('role', 'status');
  const editor = node('fieldset');
  editor.setAttribute('aria-label', 'Tool choices');
  const actions = node('div', null, {className:'row'});
  const progress = node('section');
  progress.setAttribute('aria-label', 'Setup jobs');
  const intro = node('header');
  intro.append(node('h2', onboarding?'Choose your tools':'Tool setup'),
   link(onboarding ? '#projects' : '#settings', onboarding ? 'Projects' : 'Application settings'),
   node('p', initial.canManage ? 'Choose how to run each tool. Save your choices, then apply them to start setup.' : 'Review the tools available in this workspace.'));
  if(onboarding||guided){
   if(guided){intro.querySelector('a').remove();intro.querySelector('h2').remove();}
   const steps=node('ol',null,{className:'startSteps'});
   steps.setAttribute('aria-label','Setup sequence');
   for(const title of ['Choose tools','Save choices','Apply and review'])steps.append(node('li',title));
   intro.append(steps);
  }
  if(onboarding||guided||!host.closest('.settingsWorkspace'))page.append(intro);
  page.append(status,editor,actions,progress);
  host.replaceChildren(page);
  disposeCurrent = () => {
   stopped = true;
   clearTimeout(timer);
  };

  function persist() {
   write(draftKey, dirty ? {input:draft, revision} : null);
  }
  function change() {
   dirty = true;
   persist();
   renderActions();
  }
  function reconcile(resource, keepDraft = dirty) {
   state = resource;
   revision = state.revision;
   dirty = keepDraft && state.canManage;
   if (!dirty) draft = fromServer();
   persist();
   render();
  }
  function saveInput() {
   return {expectedRevision:revision, ...draft, ...scoped};
  }
  async function operation(endpoint, input, success, replay = false) {
   if (busy || !state.canManage || stopped) return;
   busy = true;
   operationVersion++;
   status.textContent = 'Working…';
   editor.disabled = true;
   renderActions();
   renderJobs();
   try {
    const result = await mutate(api, endpoint, input, replay);
    if (!stopped) {
     status.textContent = success;
     if (result.jobId) {
      jobs.set(result.jobId, result);
      schedule(0);
     }
     if ('revision' in result) reconcile(result, endpoint === path ? false : dirty);
    }
    return result;
   } catch (error) {
    if (stopped) return;
    status.textContent = error.message;
    if (error.jobId) {
     jobs.set(error.jobId, jobs.get(error.jobId) || {jobId:error.jobId});
     schedule(0);
    }
    if (error.status === 409 && endpoint !== path + '/skip') {
     try {
      const current = await api(path);
      if (stopped) return;
      reconcile(current);
      status.textContent = error.message + ' Current setup loaded. Review your choices before retrying.';
     } catch {
      if (!stopped) status.textContent += ' Could not reload current setup. Reload this page before retrying.';
     }
    }
   } finally {
    busy = false;
    if (!stopped) {
     editor.disabled = !state.canManage;
     renderActions();
     renderJobs();
    }
   }
  }

  function licenceNotice(){
   const notice=node('p','Third-party licences and costs. Whether you self-host or connect an existing service, check that your licence covers your use. You pay providers separately for any required subscriptions, API usage or model licences. Review ');
   for(const [name,href] of [['n8n','https://github.com/n8n-io/n8n/blob/master/LICENSE.md'],['Outline','https://github.com/outline/outline/blob/main/LICENSE'],['Redis','https://github.com/redis/redis/blob/7.4/LICENSE.txt']]){
    notice.append(node('a',name,{href,target:'_blank',rel:'noopener noreferrer'}),name==='Redis'?' terms before commercial use.':', ');
   }
   return notice;
  }
  function renderTool(tool) {
   const group = node('section', null, {className:'settingsGroup'});
   const current = draft.selections.find(item => item.toolId === tool.id);
   const heading = node('h3', tool.name);
   heading.append(node('span', journey&&tool.commissioning?'Authentication required':label(tool.status), {className:'setupState'}));
   group.append(heading);
   const next={
    not_configured:'Choose a setup mode, save your choices and apply them.',
    authentication_required:'Check the account and credentials, then verify access and retry any waiting job.',
    failed:'Check the service address and prerequisites before retrying setup.',
    ready:'Verified. No setup retry needed.',connected:'Connected. No setup retry needed.'
   }[tool.status];
   if(!journey&&next&&(!toolIds||!['ready','connected'].includes(tool.status)))group.append(node('p',next));
   if (!journey && tool.description && (!toolIds || tool.core || !tool.commissioning)) group.append(node('p', tool.description));
   if (!journey && tool.message) group.append(node('p', tool.message));
   if (!journey && tool.dependencies.length) {
    const names = tool.dependencies.map(id => state.tools.find(entry => entry.id === id)?.name || id);
    group.append(node('p', 'Requires ' + names.join(', ')));
   }
   if(tool.id==='degoog'){
    group.append(link('http://127.0.0.1:18785','Open DeGoog Settings, Store: install a web engine (for example Bing), then Engines: Save as instance defaults'));
    group.append(button('Show initial DeGoog settings password',async()=>{
     try{const result=await api(path+'/bootstrap-credentials',{toolId:'degoog',requestKey:crypto.randomUUID()});
      const password=node('input',null,{type:'password',value:result.password,readOnly:true,autocomplete:'off'});
      const reveal=node('input',null,{type:'checkbox'});
      reveal.onchange=()=>{password.type=reveal.checked?'text':'password';};
      group.append(password,field('Reveal initial password',reveal));
     }catch(error){status.textContent=error.message;}
    }));
   }
   if (tool.core || !state.canManage) return group;
   const mode = node('select');
   mode.append(new Option('Do not set up', ''));
   if (tool.supportedModes.includes('self_host')) mode.append(new Option('Self-host here', 'self_host'));
   if ((!guided || tool.connectionSettingsUrl || current?.mode==='connect' || !tool.supportedModes.includes('self_host')) && tool.supportedModes.includes('connect')) mode.append(new Option('Connect existing', 'connect'));
   mode.value = current?.mode || '';
   mode.onchange = () => {
    draft.selections = draft.selections.filter(item => item.toolId !== tool.id);
    const saved = state.selections.find(item => item.toolId === tool.id && item.mode === 'connect');
    if (mode.value) draft.selections.push({
     toolId:tool.id, mode:mode.value, connectionId:mode.value === 'connect' ? saved?.connectionId ?? null : null
    });
    // A download selected for one endpoint must be chosen again after changing endpoint.
    draft.selectedModels = draft.selectedModels.filter(item => item.toolId !== tool.id);
    change();
    render();
    [...editor.querySelectorAll('select')].find(input => input.dataset.tool === tool.id)?.focus();
   };
   mode.dataset.tool = tool.id;
   if(!journey)group.append(field(tool.name + ' setup', mode));
   if(current?.mode==='self_host'&&tool.commissioning?.kind==='native_api_key'){
    const config=tool.commissioning;
    group.append(link(config.url,'Open '+tool.name+' account setup'));
    group.append(node('p','Complete sign-in and create an API key in the service settings. Verify it here to save it securely.'));
    if(tool.id==='n8n')group.append(link(config.url+'/settings/api','Open n8n API keys'));
    if(config.bootstrapCredentials){
     group.append(button('Show initial '+tool.name+' login',async()=>{
      try{
       const result=await api(path+'/bootstrap-credentials',{requestKey:crypto.randomUUID(),toolId:tool.id});
       const password=node('input',null,{type:'password',readOnly:true,value:result.password,autocomplete:'off'});
       const reveal=node('input',null,{type:'checkbox'});
       reveal.onchange=()=>{password.type=reveal.checked?'text':'password';};
       group.append(node('p','Initial login: '+result.login),password,field('Reveal initial password',reveal));
      }catch(error){status.textContent=error.message;}
     }));
    }
    const key=node('input',null,{type:'password',autocomplete:'off'});
    group.append(field(tool.name+' API key',key),button('Verify '+tool.name,async()=>{
     if(!key.value){status.textContent='Enter an API key to verify access.';return;}
     if(busy)return;
     busy=true;renderActions();
     try{
      // Secrets never enter the draft or uncertain-request ledger.
      const resource=await api(path+'/commission',{requestKey:crypto.randomUUID(),expectedRevision:state.revision,toolId:tool.id,key:key.value});
      key.value='';reconcile(resource);status.textContent=tool.name+' authenticated API verified. Retry any waiting setup job.';
     }catch(error){status.textContent=error.message;}
     finally{busy=false;renderActions();}
    }));
   }
   return group;
  }

  function renderConnections() {
   const section = node('div');
   for (const selected of draft.selections.filter(item => item.mode === 'connect')) {
    const tool = state.tools.find(item => item.id === selected.toolId);
    if (!tool || (toolIds && !toolIds.includes(tool.id))) continue;
    if(toolIds && !selected.connectionId && !tool.connectionSettingsUrl){
     section.append(node('p', 'External setup for '+tool.name+' requires a separate authorized connection.'));continue;
    }
    const info = node('p', tool.name + (selected.connectionId ? ' has a saved connection. ' : ' connection is unconfigured. '));
    if (tool.connectionSettingsUrl && /^#settings(?:$|\/)/.test(tool.connectionSettingsUrl)) {
     info.append(link(tool.connectionSettingsUrl, 'Open connection settings'));
    } else if (!selected.connectionId) info.append('A permitted connection editor is unavailable.');
    section.append(info);
   }
   // Links remain available when selections are read-only.
   return section;
  }

  function renderHardware() {
   const group = node('section', null, {className:'settingsGroup'});
   const hardware = state.hardware;
   group.append(node('h3', 'Hardware and model recommendations'));
   const basis = {
    host:'Measured host hardware', container:'Detected container limits', vm:'Detected VM limits',
    user_reported:'User-reported hardware', unknown:'Hardware source unknown'
   }[hardware.basis] || label(hardware.basis);
   group.append(node('p', basis + ' · ' + label(hardware.status)),
    node('p', 'CPU ' + (hardware.cpu ?? 'Unknown') + ' · RAM ' + bytes(hardware.ramBytes) + ' · Free disk ' + bytes(hardware.diskFreeBytes)),
    node('p', hardware.gpus.length ? hardware.gpus.map(gpu =>
     (gpu.name || 'Unknown GPU') + ' · VRAM ' + bytes(gpu.vramBytes) + ' · ' +
     (gpu.available == null ? 'availability unknown' : gpu.available ? 'available' : 'unavailable')).join('; ') : 'GPU availability and VRAM are unknown.'));
   if (hardware.basis !== 'host') group.append(node('p', 'Container and VM limits can differ from physical host capacity.'));
   const reported = draft.reportedHardware || (hardware.basis === 'user_reported' ? hardware : {});
   const input = (name, value, oninput, numeric = false) => {
    const control = node('input', null, {value:value ?? '', type:numeric ? 'number' : 'text'});
    if (numeric) {control.min = '0'; control.step = 'any';}
    control.oninput = () => {oninput(control.value); change();};
    group.append(field(name, control));
   };
   const update = values => { draft.reportedHardware = {...(draft.reportedHardware || {}), ...values}; };
   const gib = value => value == null ? '' : value / 1024 ** 3;
   const capacity = value => value === '' ? null : Math.max(0, Math.round(Number(value) * 1024 ** 3));
   input('Reported CPU', reported.cpu, cpu => update({cpu:cpu || null}));
   input('Reported RAM (GiB)', gib(reported.ramBytes), value => update({ramBytes:capacity(value)}), true);
   input('Reported free disk (GiB)', gib(reported.diskFreeBytes), value => update({diskFreeBytes:capacity(value)}), true);
   const gpu = reported.gpus?.[0] || {};
   const updateGpu = values => {
    const gpus = draft.reportedHardware?.gpus || reported.gpus || [];
    update({gpus:[{name:null, vramBytes:null, available:null, ...gpus[0], ...values}, ...gpus.slice(1)]});
   };
   input('Reported GPU', gpu.name, name => updateGpu({name:name || null}));
   input('Reported GPU VRAM (GiB)', gib(gpu.vramBytes), value => updateGpu({vramBytes:capacity(value)}), true);
   return group;
  }

  function renderModels() {
   const group = node('section', null, {className:'settingsGroup'});
   group.append(node('h3', 'Ollama models'));
   if (state.models.installed.length) group.append(node('p', 'Installed: ' + state.models.installed.map(item =>
    typeof item === 'string' ? item : item.model).join(', ')));
   const isSame = (a, b) => a.toolId === b.toolId && a.model === b.model && a.role === b.role;
   const relevant = item => !embeddingOnly || item.role === 'embedding';
   const recommendations=state.models.recommendations.filter(relevant);
   const candidates = [...recommendations, ...draft.selectedModels.filter(item => relevant(item) && !recommendations.some(candidate => isSame(candidate, item)))];
   if(embeddingOnly)group.append(node('p','Auto-RAG requires an embedding model. Select Ollama above to download one.'));
   if (!candidates.length) group.append(node('p', 'No model recommendations are available.'));
   const missing = [...new Map(recommendations.filter(item => !item.installed && item.recommended !== false &&
    !draft.selectedModels.some(choice => choice.role === item.role || choice.model === item.model))
    .map(item => [item.model, item])).values()];
   const total = missing.reduce((sum, item) => sum + (item.downloadBytes || 0), 0);
   group.append(node('p', 'Hardware estimates do not establish coding quality. Confirm the inference host and refresh inventory before downloading.'));
   if (!embeddingOnly && missing.length && draft.selections.some(item => item.toolId === 'ollama')) {
    group.append(button('Download all recommended models \u00b7 about ' + bytes(total) + ' additional', () => {
     if (!confirm('Select about ' + bytes(total) + ' of downloads? Existing role choices stay unchanged. Save and apply to start.')) return;
     for (const {toolId,model,role} of missing) {
      if (!draft.selectedModels.some(item => item.role === role || item.model === model))
       draft.selectedModels.push({toolId,model,role,download:true});
     }
     change();
     render();
    }));
   }
   for (const candidate of candidates) {
    const item = {toolId:candidate.toolId, model:candidate.model, role:candidate.role};
    const selection = draft.selections.find(entry => entry.toolId === item.toolId);
    const tool = state.tools.find(entry => entry.id === item.toolId);
    const selected = draft.selectedModels.find(entry => isSame(entry, item));
    const check = node('input', null, {type:'checkbox', checked:Boolean(selected?.download),
     disabled:!selection && !tool?.core && !selected});
    check.onchange = () => {
     draft.selectedModels = draft.selectedModels.filter(entry => entry.role !== item.role);
     if (check.checked) draft.selectedModels.push({...item, download:true});
     change();
     render();
    };
    const details = candidate.reason || candidate.message || candidate.description;
    const label = field((selection?.mode === 'connect' ? 'Download to existing endpoint: ' : 'Download ') +
     item.model + ' (' + item.role + ')', check);
    label.style.display = 'flex';
    label.style.alignItems = 'center';
    label.style.justifyContent = 'space-between';
    check.style.width = 'auto';
    group.append(label);
    if (details) group.append(node('p', (candidate.recommended ? 'Recommended. ' : '') + details));
   }
   return group;
  }

  let connections = node('div');
  editor.after(connections);

  const pref='Setup preference',services='Services',checks='System readiness',models='Local models',
   review='Review',install='Installation',verify='Verification',done='Complete';
  const names={outline:'Documentation',openproject:'Stories',n8n:'Workflows',runner:'Code execution',
   ollama:'Local models',indexer:'Knowledge search',ddgs:'Web research',degoog:'Web research'};
  const providers={outline:'docs',openproject:'tracking',ddgs:'research',degoog:'research',
   ollama:'models',n8n:'workflows',runner:'executor',indexer:'knowledge'};
  const runtimeChecks={n8n:'n8n',runner:'runner',ollama:'ollama',ddgs:'ddgs',degoog:'degoog',indexer:'rag'};
  const reachable=new Set();
  const key=scope+'.journey';
  const tool=id=>state.tools.find(t=>t.id===id);
  const available=()=>Object.keys(names).filter(id=>tool(id)&&(!rootIds||rootIds.includes(id)));
  const choice=id=>draft.selections.find(c=>c.toolId===id);
  const ready=id=>['ready','connected'].includes(tool(id)?.status);
  const verified=new Set();
  let step,preference='Recommended setup',external=[],jobId,footer,body,panel,checking=false;
  const job=()=>jobs.get(jobId);
  const selected=()=>available().filter(id=>choice(id)?.mode==='self_host'&&!external.includes(id));
  function dependencies(){
   const ids=new Set(selected());
   for(const id of ids)for(const dep of tool(id)?.dependencies||[])ids.add(dep);
   return [...ids].filter(id=>!selected().includes(id));
  }
  const local=()=>selected().some(id=>id==='ollama'||id==='indexer');
  const chosenModels=()=>local()?draft.selectedModels.filter(m=>!rootIds||rootIds.includes('ollama')||embeddingOnly&&m.role==='embedding'):[];
  const catalog=()=>{
   const candidates=[...state.models.recommendations];
   for(const item of state.models.installed){
    const model=item.model||item;
    if(typeof model!=='string'||candidates.some(c=>c.model===model))continue;
    for(const role of new Set(candidates.map(c=>c.role)))
     candidates.push({model,role,installed:true,reason:'Installed locally. Compatibility will be checked during setup.'});
   }
   return candidates;
  };
  const downloads=()=>chosenModels().filter(m=>m.download&&!catalog().some(c=>c.model===m.model&&c.installed));
  const storage=()=>downloads().reduce((sum,m)=>sum+(catalog().find(c=>c.model===m.model)?.downloadBytes||0),0);
  const pendingAuth=()=>[...selected(),...dependencies()].filter(id=>{
   const result=job()?.steps?.find(s=>s.toolId===id&&!s.model);
   if(result?.message?.startsWith('The installer could not start')||result?.message?.startsWith('n8n is still starting'))return false;
   return !ready(id)&&(tool(id)?.commissioning||id==='degoog');
  });
  const connected=id=>verified.has(id)||reachable.has(id);
  const unfinished=()=>[...new Set([...selected(),...dependencies()].filter(id=>!ready(id)).concat(external.filter(id=>!connected(id)),
   (job()?.steps||[]).filter(s=>s.status!=='ready').map(s=>s.model||s.toolId)))];
  function sequence(){
   return [...(onboarding?['Welcome']:[]),...(!rootIds?[pref]:[]),services,...(selected().length?[checks]:[]),
    ...(local()?[models]:[]),review,...(selected().length||jobId?[install]:[]),
    ...(pendingAuth().length||step===verify?[verify]:[]),done];
  }
  function remember(){
   if(!journey||stopped)return;
   localStorage.setItem(key,JSON.stringify({step,preference,external,jobId,revision,
    selections:draft.selections,selectedModels:draft.selectedModels}));
  }
  function begin(){
   const saved=JSON.parse(localStorage.getItem(key)||'null');
   step=rootIds?services:pref;
   if(saved&&saved.revision===revision){
    ({step,preference,external,jobId}=saved);
    draft.selections=saved.selections;
    draft.selectedModels=saved.selectedModels;
    dirty=true;
   }else if(rootIds){
    for(const id of available())if(!choice(id))setMode(id,'self_host');
    if(!savedDraft&&toolIds.includes('ollama'))draft.selectedModels=draft.selectedModels.filter(m=>!m.download||!rootIds.includes('ollama')&&(!embeddingOnly||m.role!=='embedding'));
   }else if(!savedDraft)draft.selectedModels=draft.selectedModels.filter(m=>!m.download);
   const current=state.jobs.find((j,i)=>(active(j.status)||onboarding&&i===0&&j.canRetry&&!savedDraft&&saved?.revision!==state.revision)&&
    (!rootIds||j.steps?.some(s=>rootIds.includes(s.toolId))&&j.steps.every(s=>toolIds.includes(s.toolId))));
   if(current){jobId=current.jobId;step=install;}
   if(jobId&&!job()){jobId=null;step=review;}
   if(!sequence().includes(step))step=services;
   window.addEventListener('focus',connectionsChanged);
   const disposeOld=disposeCurrent;
   disposeCurrent=()=>{window.removeEventListener('focus',connectionsChanged);disposeOld();};
   void connectionsChanged();
  }
  let connectionGeneration=0;
  async function connectionsChanged(){
   const generation=++connectionGeneration;
   try{
    const groups=[...new Set(external.filter(id=>runtimeChecks[id]).map(id=>providers[id]))];
    const [result,...checks]=await Promise.all([
     api('integrations/platform').catch(()=>null),
     ...groups.map(service=>api('settings',{action:'testRuntime',service,fields:{}}).catch(()=>null))
    ]);
    if(stopped||generation!==connectionGeneration)return;
    verified.clear();
    for(const [id,group] of Object.entries(providers))
     if(['docs','tracking','research'].includes(group)&&result?.connections?.some(c=>c.providerId.startsWith(group+'.')&&c.status==='verified'))verified.add(id);
    reachable.clear();
    for(const id of external)if(checks[groups.indexOf(providers[id])]?.health?.services?.[runtimeChecks[id]]?.ok===true)reachable.add(id);
    if(step===services&&external.length)status.textContent=external.every(connected)?'Connection checks passed.':'Test and save each connection, then check again.';
    if([services,review,done].includes(step))draw();
   }catch{ /* Unavailable providers cannot be counted as verified. */ }
  }
  function setMode(id,mode){
   connectionGeneration++;
   status.textContent='';
   external=external.filter(x=>x!==id);
   draft.selections=draft.selections.filter(c=>c.toolId!==id);
   if(mode==='external')external.push(id);
   if(mode==='self_host')draft.selections.push({toolId:id,mode,connectionId:null});
   if(id==='ollama'&&mode!=='self_host')draft.selectedModels=[];
   dirty=true;
  }
  function go(next){
   step=next;status.textContent='';draw();
   body.closest('.guidedFlow').scrollTop=0;
   body.querySelector('h1')?.focus();
   if(step===checks)void refresh();
  }
  async function refresh(){
   if(busy||checking)return;
   checking=true;draw();
   const result=await operation(path+'/refresh',{rootIds:selected(),...(draft.reportedHardware?{reportedHardware:draft.reportedHardware}:{})},'');
   checking=false;
   if(!result)status.textContent+=' Check the installer and try again.';
   if(!stopped)draw();
  }
  async function leave(complete=false){
   if(busy)return;
   remember();
   if(onboarding){
    const finish=complete&&!unfinished().length&&selected().length;
    if(!await operation(path+(finish?'/finish':'/defer'),finish?{expectedRevision:state.revision}:{},''))return;
   }
   if(complete){localStorage.removeItem(key);write(draftKey,null);}
   if(onExit)onExit();else location.hash='#projects';
  }
  async function start(){
   if(busy)return;
   if(!selected().length)return go(done);
   const roots=selected();
   if(local()&&!choice('ollama')&&chosenModels().length)setMode('ollama','self_host');
   const pending=read(operationsKey)||{};
   const apply=path+'/apply';
   if(!pending[apply]){
    const prior=pending[path]?.input;
    const replay=prior&&JSON.stringify({...prior,expectedRevision:revision})===JSON.stringify(saveInput());
    const saved=await operation(path,saveInput(),'',replay);
    if(!saved||stopped)return;
   }
   const result=await operation(apply,{expectedRevision:state.revision,rootIds:roots},'',Boolean(pending[apply]));
   if(result&&!stopped){jobId=result.jobId;go(install);}
  }
  function row(title,value){
   const line=node('div',null,{className:'gfRow'});
   line.append(node('strong',title),node('div',value));body.append(line);
   return line;
  }
  function heading(title,description){
   body.append(node('h1',title,{tabIndex:-1}),node('p',description));
  }
  function details(title,...items){
   panel.replaceChildren(button('Close',()=>panel.close()),node('h2',title),...items);
   panel.showModal();
  }
  function providerLink(id){
   return node('a',verified.has(id)?'Verified · Review ↗':reachable.has(id)?'Reachable · Review ↗':'Connect provider ↗',
    {href:'/#settings/integrations/'+providers[id],target:'_blank',rel:'noopener noreferrer'});
  }
  function draw(){
   if(stopped)return;
   remember();
   const shell=frame(sequence(),step,()=>leave());
   shell.page.dataset.toolSetup='';
   body=shell.main;panel=node('dialog',null,{className:'gfPanel'});
   footer=node('div',null,{className:'gfActions'});
   host.replaceChildren(shell.page);
   if(step===pref){
    heading('How would you like to start?','Choose how Auto-PM should prepare your workspace. You can adjust each service before installation.');
    for(const [title,description] of [['Recommended setup','Self-host the recommended tools and reuse working services.'],
     ['Custom setup','Choose individual tools or connect existing providers.'],['Set up later','Open Auto-PM and return through Integrations Manager.']]){
     const input=node('input',null,{type:'radio',name:'preference',checked:preference===title});
     input.onchange=()=>{preference=title;remember();controls();};
     const option=node('label',null,{className:'gfChoice'});
     const text=node('div',node('strong',title));text.append(node('p',description));option.append(input,text);body.append(option);
    }
   }else if(step===services){
    heading(rootIds?names[available()[0]]:'Choose your services','Dependencies are included automatically. Skipping a service leaves its installation and credentials intact.');
    body.append(licenceNotice());
    for(const id of available()){
     const t=tool(id),select=node('select');
     select.setAttribute('aria-label',t.name+' setup');
     select.dataset.tool=id;
     select.add(new Option(ready(id)?'Keep existing':'Self-host here','self_host'));
     if(providers[id])select.add(new Option(verified.has(id)?'Keep verified provider':'Connect existing','external'));
     select.add(new Option('Skip for now',''));
     select.value=external.includes(id)?'external':choice(id)?.mode==='self_host'?'self_host':'';
     select.onchange=()=>{setMode(id,select.value);persist();draw();body.querySelector('[data-tool="'+id+'"]').focus();};
     const title=node('div',names[id]);title.append(node('small',t.name));
     const right=node('div',select);
     if(external.includes(id))right.append(providerLink(id));
     row(title,right);
    }
    if(external.length){
     body.append(node('p','Test and save the provider in Integrations Manager, then return here. A reachable server may still require project credentials.'),button('Check connections',connectionsChanged));
    }
    if(external.some(id=>dependencies().includes(id)))
     body.append(node('p','A selected self-hosted service requires a local copy of '+list(external.filter(id=>dependencies().includes(id)))+'. Change the dependent service or choose self-hosting to continue.'));
   }else if(step===checks){
    heading(rootIds?'Installation requirements for '+list(rootIds):'System readiness',checking?'Checking the installer and service inventory…':'Review the installation environment. Hardware readings may reflect container limits.');
    const h=state.hardware;
    row('Docker and installer',installerReady()?'Ready':state.installationEnabled===false?'Open the local installer':'Start the installer and retry');
    row('Available storage',bytes(h.diskFreeBytes));row('Memory',bytes(h.ramBytes));
    row('CPU',String(h.cpu??'Unknown'));
    row('Graphics processor',h.gpus.map(g=>(g.name||'GPU')+' · '+bytes(g.vramBytes)+' VRAM').join(', ')||'Not detected');
    row(rootIds?'Selected services already verified':'Existing services',list(selected().filter(ready)));
    row('Required dependencies',list(dependencies().filter(id=>!ready(id))));
    if(state.installationEnabled===false)body.append(node('p','Open Guided Setup on the installation host using the configured local Auto-PM address. Sign in with an administrator account there.'));
    const retryCheck=button('Check again',refresh);retryCheck.disabled=checking;
    body.append(retryCheck,button('View details',()=>details(checks,renderHardware())));
   }else if(step===models){
    heading('Choose local models','Select a model for each role you need. Downloads begin only after you start setup.');
    if(state.models.installed.length)row('Installed',state.models.installed.map(m=>m.model||m).join(', '));
    for(const role of new Set(catalog().map(c=>c.role))){
     if(!selected().includes('ollama')&&role!=='embedding')continue;
     const title=({assistant:'Chat',develop:'Development',embedding:'Embeddings',reviewer:'Review'})[role]||label(role);
     const select=node('select');select.setAttribute('aria-label',title);
     select.add(new Option('No change',''));
     for(const c of catalog().filter(c=>c.role===role)){
      select.add(new Option(c.model+' · '+(c.installed?'Installed':bytes(c.downloadBytes))+(c.recommended?' · Recommended':c.fit==='Limited'?' · Limited capacity':''),c.model));
     }
     select.value=chosenModels().find(m=>m.role===role)?.model||'';
     select.onchange=()=>{
      draft.selectedModels=draft.selectedModels.filter(m=>m.role!==role);
      if(select.value)draft.selectedModels.push({role,toolId:'ollama',model:select.value,download:!catalog().find(c=>c.model===select.value).installed});
      dirty=true;persist();draw();
     };
     const picker=node('div',select);
     const suggestion=catalog().find(c=>c.role===role&&c.recommended);
     if(suggestion)picker.append(node('small','Recommended · '+suggestion.model));
     row(title,picker);
    }
    row('Additional storage',bytes(storage()));
    if(state.hardware.diskFreeBytes!=null&&storage()>state.hardware.diskFreeBytes)
     body.append(node('p','The downloads exceed available storage. Choose smaller models or free space and check the system again.'));
    if(selected().includes('indexer')&&!chosenModels().some(m=>m.role==='embedding'))
     body.append(node('p','Auto-RAG requires an embedding model. Select one above if it is not already installed.'));
    body.append(button('View model details',()=>details(models,...catalog().map(c=>node('p',c.model+' · '+c.reason)))));
   }else if(step===review){
    heading('Review your setup','Check your choices before starting. Existing services will be verified first.');
    body.append(licenceNotice());
    row('Install if missing',list(selected().filter(id=>!ready(id))));
    row('Reuse',list(selected().filter(ready)));
    row('External providers',list(external));
    row('Dependencies',list(dependencies()));
    row('Model downloads',downloads().map(m=>m.model).join(', ')||'None');
    row('Additional model storage',bytes(storage()));
    row('Skipped',list(skipped()));
   }else if(step===install){
    heading('Setting up Auto-PM','You can save and exit while installation continues.');
    body.append(progress);
   }else if(step===verify){
    heading('Verify access','Sign in to each service and verify an API key. Project permissions are configured separately.');
    const [first,...rest]=pendingAuth();
    if(first)body.append(renderTool(tool(first)));
    if(rest.length)row('Next',list(rest));
    if(!pendingAuth().length)body.append(node('p','Access verified. Retry any waiting installation checks.'));
   }else{
    heading(unfinished().length?'Setup summary':'Your workspace is ready','You can return to Guided Setup from Integrations Manager.');
    row('Services configured',String(selected().filter(ready).length+external.filter(id=>verified.has(id)).length));
    if(external.some(id=>reachable.has(id)&&!verified.has(id)))row('Reachable servers',list(external.filter(id=>reachable.has(id)&&!verified.has(id))));
    row('Additional actions required',String(unfinished().length));
    row('Skipped',String(skipped().length));
    if(unfinished().length){
     row('Needs attention',list(unfinished()));
     body.append(button('Review remaining actions',()=>go(pendingAuth().length?verify:jobId?install:services)));
    }
   }
   body.append(status,footer,panel);
   controls();updateProgress();
  }
  function installerReady(){return state.installationEnabled!==false&&ready('control');}
  function list(ids){return ids.map(id=>tool(id)?.name||id).join(', ')||'None';}
  function skipped(){return available().filter(id=>![...selected(),...external,...dependencies()].includes(id));}
  function controls(){
   if(!footer)return;
   footer.replaceChildren();
   const sequenceNow=sequence(),index=sequenceNow.indexOf(step);
   const previous=sequenceNow[index-1];
   const add=(title,fn,disabled=false)=>{
    const b=button(title,fn);b.disabled=busy||disabled;footer.append(b);
   };
   if(previous&&previous!=='Welcome'&&step!==done&&!(step===install&&(!job()?.steps||running(job()?.status))))
    add('Back',()=>{if(step===install)jobId=null;go(previous);});
   if(step===pref)add(preference==='Set up later'?'Open Auto-PM':'Continue',()=>{
    if(preference==='Set up later')return leave();
    if(preference==='Recommended setup'){
     for(const id of available())if(!external.includes(id))setMode(id,verified.has(id)?'external':'self_host');
    }
    go(services);
   });
   else if(step===review)add('Start setup',start,selected().length>0&&!installerReady());
   else if(step===install)add(pendingAuth().length?'Verify access':'Continue',()=>go(pendingAuth().length?verify:done),!job()?.steps||running(job()?.status));
   else if(step===verify&&job()?.canRetry&&!pendingAuth().length)add('Retry checks',()=>retry('retry'));
   else if(step===done)add(guided?'Return to Integrations Manager':'Open Auto-PM',()=>leave(true));
   else add('Continue',()=>go(sequenceNow[index+1]),step===checks&&(!installerReady()||checking)||
    step===services&&external.some(id=>!connected(id)||dependencies().includes(id))||step===models&&state.hardware.diskFreeBytes!=null&&storage()>state.hardware.diskFreeBytes);
  }
  async function retry(action){
   const result=await operation(path+'/jobs/'+encodeURIComponent(jobId)+'/'+action,{},'');
   if(result&&!stopped)go(install);
  }
  function updateProgress(){
   if(step!==install||!progress.isConnected)return;
   const current=job();
   progress.replaceChildren();
   if(!current?.steps){progress.append('Retrieving installation status…');controls();return;}
   for(const s of current.steps){
    const line=node('div',null,{className:'gfRow'});
    const stateName=({ready:'Verified',running:'Configuring',queued:'Waiting',failed:'Needs attention'})[s.status]||label(s.status);
    line.append(node('strong',s.model||tool(s.toolId)?.name||s.id),node('span',stateName+
     (s.status==='running'&&Number.isFinite(s.progressPercent)?' · '+s.progressPercent+'%':'')));
    progress.append(line);
   }
   if(current.canRetry)progress.append(button('Retry job',()=>retry('retry')));
   if(current.canCancel)progress.append(button('Cancel job',()=>retry('cancel')));
   progress.append(button('View installation details',()=>details('Installation details',
    ...current.steps.map(s=>node('p',(s.model||tool(s.toolId)?.name||s.id)+' · '+label(s.status)+' '+(s.message||''))))));
   controls();
  }


  function render() {
   if(journey)return draw();
   editor.disabled = busy || !state.canManage;
   const tools = node('div', null, {className:'setupTools'});
   tools.append(...(toolIds?toolIds.map(id=>state.tools.find(tool=>tool.id===id)).filter(Boolean):state.tools).map(renderTool));
   editor.replaceChildren(licenceNotice(),tools);
   if(!rootIds||rootIds.includes('ollama'))editor.append(renderHardware(),renderModels());
   else if(embeddingOnly)editor.append(renderModels());
   const replacement = renderConnections();
   connections.replaceWith(replacement);
   connections = replacement;
   renderActions();
   renderJobs();
  }

  function renderActions() {
   if(journey)return controls();
   const focused = document.activeElement?.textContent;
   actions.replaceChildren();
   if (!state.canManage) {
    actions.append(node('p', 'Ask an administrator to change tool setup.'));
    return;
   }
   const pending = read(operationsKey) || {};
   const add = (title, action, disabled = false) => {
    const control = button(title, action);
    if (actions.children.length === (dirty || pending[path] ? 0 : 1)) control.classList.add('setupPrimary');
    control.disabled = busy || disabled;
    actions.append(control);
    if (focused === title && !control.disabled) control.focus();
   };
   const pendingSave = pending[path];
   const replaySave = pendingSave && JSON.stringify({...pendingSave.input, expectedRevision:revision}) === JSON.stringify(saveInput());
   if(toolIds && !toolIds.some(id=>state.tools.some(tool=>tool.id===id&&!tool.core)))return;

   add('Save choices', () => operation(path, saveInput(), 'Choices saved.', replaySave), !dirty && !pendingSave);
   const applyEndpoint = path + '/apply';
   add(pending[applyEndpoint] ? 'Recover apply request' : 'Apply saved choices',
    () => operation(applyEndpoint, {expectedRevision:state.revision,...scoped}, 'Setup job received.', Boolean(pending[applyEndpoint])),
    (dirty || (rootIds && !state.selections.some(item=>rootIds.includes(item.toolId)))) && !pending[applyEndpoint]);
   if(!rootIds||rootIds.includes('ollama'))add('Refresh hardware and models', () => operation(path + '/refresh',
    draft.reportedHardware ? {reportedHardware:draft.reportedHardware} : {}, 'Hardware and model information refreshed.'));
   if (onboarding) {
    const exit = async (kind, input) => {
     const result = await operation(path + '/' + kind, input, 'Setup ' + (kind === 'skip' ? 'skipped.' : 'finished.'));
     if (!result || stopped) return;
     if (kind === 'skip') showSettling(host, result.jobs);
     location.hash = '#projects';
    };
    add('Finish', () => exit('finish', {expectedRevision:state.revision}), dirty);
    add('Skip', () => exit('skip', {}));
   }
   if (dirty) actions.append(node('p', 'Save your changes before applying.'));
  }

  function renderJobs() {
   if(journey)return updateProgress();
   const rows = [];
   for (const job of jobs.values()) {
    if(rootIds && (!job.steps?.some(step=>rootIds.includes(step.toolId)) || job.steps.some(step=>!toolIds.includes(step.toolId))))continue;
    const group = node('section', null, {className:'settingsGroup'});
    group.append(node('h3', 'Setup job · ' + label(job.status)), node('p', job.message));
    for (const step of job.steps || []) {
     const name = state.tools.find(tool => tool.id === step.toolId)?.name || step.toolId;
     const row = node('p', [name || step.id, step.model, label(step.status), step.message].filter(Boolean).join(' · '));
     if (step.progressPercent != null) {
      const bar = node('progress', null, {max:100, value:step.progressPercent});
      bar.setAttribute('aria-label', (step.model || name || step.id) + ' progress');
      row.append(' ', bar, ' ' + step.progressPercent + '%');
     }
     group.append(row);
    }
    for (const [allowed, action, title] of [[job.canRetry, 'retry', 'Retry job'], [job.canCancel, 'cancel', 'Cancel job']]) {
     if (!allowed || !state.canManage) continue;
     const control = button(title, () => operation(path + '/jobs/' + encodeURIComponent(job.jobId) + '/' + action, {}, title + ' requested.'));
     control.disabled = busy;
     group.append(control);
    }
    rows.push(group);
   }
   if (progress.childNodes.length || rows.length) progress.replaceChildren(...rows);
  }

  function schedule(delay = 1800) {
   clearTimeout(timer);
   if (!stopped) timer = setTimeout(poll, delay);
  }
  async function poll() {
   if (stopped) return;
   if (busy) return schedule();
   const version = operationVersion;
   const known = new Set([...state.jobs.map(job => job.jobId), ...jobs.keys(), ...(read(operationsKey)?.jobs || [])]);
   let again = false;
   let refresh = false;
   for (const id of known) {
    try {
     const previous = jobs.get(id);
     if (previous?.steps && !running(previous.status)) continue;
     const job = await api(path + '/jobs/' + encodeURIComponent(id));
     if (stopped) return;
     if (version !== operationVersion) return schedule();
     jobs.set(id, job);
     again ||= running(job.status);
     refresh ||= previous?.status !== job.status && !running(job.status);
    } catch (error) {
     if (stopped) return;
     if (version !== operationVersion) return schedule();
     if (![401,403,404].includes(error.status)) again = true;
     status.textContent = 'Could not check setup progress. ' + error.message;
    }
   }
   if (refresh && !busy) {
    try {
     const result = await api(path);
     if (!stopped && version === operationVersion && result.revision >= state.revision) {
      if (!dirty) reconcile(result);
      else {
       state = result;
       // Preserve the revision the draft was edited against until the server checks it.
       render();
      }
     }
    } catch (error) {
     if (!stopped) status.textContent = error.message;
    }
   }
   if (!stopped) renderJobs();
   if (!journey && !guided && !stopped && state.onboarding.status === 'skipped') showSettling(host, [...jobs.values()]);
   if (again) schedule();
  }

  for (const job of state.jobs) jobs.set(job.jobId, job);
  if(journey)begin();
  render();
  schedule(0);
  return {busy:()=>busy};
 }

 function showSettling(host, jobs) {
  document.getElementById('toolSetupSettling')?.remove();
  const pending = [...new Map(jobs.map(job => [job.jobId, job])).values()].filter(job => active(job.status));
  if (!pending.length) return;
  const notice = node('p', 'Setup skipped. ' + pending.length + ' setup job(s) still settling or awaiting reconciliation. ');
  notice.id = 'toolSetupSettling';
  notice.setAttribute('role', 'status');
  notice.append(link(settings, 'View installation progress'));
  host.before(notice);
 }

 window.AutoPMToolSetup = {owner, mount, dispose, showSettling};
})();

'use strict';
window.mountIntegrationManager=async function(host,session,setupApi,context={}){
 if(!session.allowed)return;
 try{
  const response=await fetch('/integration-manager.html');
  if(!response.ok)throw Error();
  host.innerHTML=await response.text();
  if(!host.isConnected)return;
 }catch{
  host.innerHTML='<p role="alert">Connections unavailable.</p><button>Retry</button>';
  host.querySelector('button').onclick=()=>window.mountIntegrationManager(host,session,setupApi,context);
  return;
 }
 host.classList.add('managerPanel');
 const $=id=>host.querySelector('#'+id);
const status=$('integrationFeedback'),provider=$('provider'),form=$('form');
let providers=[],connections=[],editing=null,revision=0;
const announce=value=>{status.textContent=value;};
function retryLoad(error,saved=false){
 const retry=document.createElement('button');
 retry.textContent='Retry';
 retry.onclick=()=>{retry.disabled=true;load().catch(retryLoad);};
 status.replaceChildren(saved?'Connection saved. Could not refresh this scope. ':'Could not load this scope. ',retry);
}
async function api(path,body){
 const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok)throw Error(data.error?.message||data.error||'Integration request failed.');
 return data;
}
const {projectId,featureId,name}=context;
const workspace=!projectId&&!featureId;
const routeParts=location.hash.split('/');
function updateRoute(suffix=''){
 if(workspace&&host.isConnected)history.replaceState(history.state,'','#settings/integrations/'+encodeURIComponent(service[0])+suffix);
}
const scopeName=featureId?'Feature · '+name:projectId?'Project · '+name:'Workspace';
let busy=false;
const allowed=id=>id==='reporting'||(workspace?id!=='repositories':dimensions.has(id)||(session.admin&&!featureId&&['repositories','workflows'].includes(id)));
const services=[
 ['docs','Documentation',['outline']],
 ['tracking','Stories',['openproject']],
 ['workflows','Workflows',['n8n']],
 ['design','Design',['design']],
 ['executor','Code execution',['runner']],
 ['research','Web research',['ddgs','degoog']],
 ['repositories','Repositories',['github']],
 ['models','Local models',['ollama']],
 ['knowledge','Knowledge search',['indexer']],
 ['reporting','Reporting',['reporting']],
 ['observability','Observability',['observability']],
 ['system','Infrastructure',['workspace','postgres','control']]
];
const dimensions=new Set(['docs','tracking','design','executor','research']);
let service=services[0],setup;
const belongs=id=>id.startsWith(service[0]+'.');
const runtimeServices={
 workflows:['n8n server',['n8n'],[['n8nUrl','n8n address']]],
 executor:['Runner',['runner'],[['runnerUrl','Runner address'],['runnerToken','Runner token','password']]],
 research:['Search services',['ddgs','degoog'],[['ddgsUrl','DuckDuckGo address'],['degoogUrl','DeGoog address'],['degoogApiKey','DeGoog API key','password']]],
 models:['Ollama server',['ollama'],[['ollamaUrl','Ollama address']]],
 knowledge:['Search indexer',['rag'],[['indexerUrl','Indexer address']]],
 observability:['Monitoring services',['signoz','langfuse','otelGateway'],[]],
 system:['Core services',['workspace','postgres','stackControl'],[]]
};
function serviceForm(parent,title,fields,read,write,checks=[]){
 const card=document.createElement('form');
 card.className='prefCard serviceForm';
 card.innerHTML='<header class="serviceHead"><h3></h3><div class="connectionActions"><button type="reset">Discard</button><button class="primary" type="submit">Save Changes</button></div></header><div class="inputs"></div><p role="status"></p>';
 card.querySelector('h3').textContent=workspace&&fields.length?'Connection settings':title;
 const runner=workspace&&checks.includes('runner');
 const showChecks=workspace&&checks.length&&(runner||!fields.length);
 const prompt=runner?'Test connection before saving the Runner settings.':'Test connection to check each service.';
 const controls=card.querySelector('.connectionActions'),status=card.querySelector('p');
 const inputs=card.querySelector('.inputs');
 const lock=value=>{for(const field of card.elements)field.disabled=value;if(checks.length&&fields.length)card.querySelector('[type=submit]').disabled=true;};
 function display(data){
  inputs.replaceChildren();
  for(const [name,label,type='url'] of fields){
   const row=document.createElement('label'),field=document.createElement('input');
   row.textContent=label;field.type=type;field.name=name;
   if(type==='password'){
    field.autocomplete='new-password';
    field.placeholder=data.custom||data.secrets?.[name]?.set?'Leave blank to keep saved key':'Enter key';
    field.required=name==='key'&&!data.custom;
   }else{field.defaultValue=data[name]||'';field.required=name!=='ids';}
   row.append(field);inputs.append(row);
  }
  if(showChecks)pending();
  delete card.dataset.dirty;
 }
 card.oninput=()=>{if(checks.length)card.querySelector('[type=submit]').disabled=true;card.dataset.dirty='true';inputs.querySelectorAll('.probeRow').forEach(row=>row.remove());status.textContent='';if(showChecks)pending();};
 card.onreset=()=>{if(checks.length)card.querySelector('[type=submit]').disabled=true;inputs.querySelectorAll('.probeRow').forEach(row=>row.remove());delete card.dataset.dirty;status.textContent='';if(showChecks)pending();};
 card.onsubmit=async event=>{
  event.preventDefault();
  if(checks.length&&card.querySelector('[type=submit]').disabled)return;
  const body=Object.fromEntries(new FormData(card));
  if(!body.key)delete body.key;
  lock(true);card.inert=true;
  try{display(await write(body));status.textContent='Changes saved.';}
  catch{status.textContent='Could not save. Check the fields and retry.';}
  finally{card.inert=false;lock(false);}
 };
 if(!fields.length)controls.replaceChildren();
 if(checks.includes('n8n'))inputs.after(Object.assign(document.createElement('p'),{textContent:'Tests server readiness only. This check does not run workflows or validate project keys.'}));
 const names={signoz:'SigNoz',langfuse:'Langfuse',otelGateway:'OpenTelemetry gateway',workspace:'Workspace',postgres:'PostgreSQL',stackControl:'Installer',rag:'Indexer',runner:'Runner',ddgs:'DuckDuckGo',degoog:'DeGoog',ollama:'Ollama',n8n:'n8n'};
 function pending(){
  results();
  status.textContent=prompt;
 }
 function results(health){
  inputs.querySelectorAll('.probeRow').forEach(row=>row.remove());
  for(const name of checks){
   const row=document.createElement('div'),state=document.createElement('strong');
   row.className='probeRow';row.classList.toggle('pending',!health);row.textContent=names[name]||name;
   const ok=health?.services?.[name]?.ok;
   state.textContent=health?({true:'Reachable',false:'Unreachable'}[ok]||'No result'):'Not tested';
   state.dataset.result=String(ok);row.append(state);inputs.append(row);
  }
 }

 if(checks.length)controls.prepend(action('Test connection',async()=>{
  if(!card.reportValidity())return;
  if(fields.length)card.querySelector('[type=submit]').disabled=true;
  const fieldsDraft=Object.fromEntries(new FormData(card));card.inert=true;
  status.textContent='Testing connection…';
  try{
   const {health}=fields.length?await api('/api/settings',{action:'testRuntime',service:service[0],fields:fieldsDraft}):await api('/api/settings');
   results(health);status.textContent='';
   if(fields.length)card.querySelector('[type=submit]').disabled=!checks.every(key=>health?.services?.[key]?.ok===true);
  }catch{status.textContent='Test failed. Retry the connection check.';}finally{card.inert=false;}
 }));
 const help=[...card.querySelectorAll('p:not([role])')];
 if(showChecks){
  if(runner){
   card.querySelector('h3').textContent='Runner connection';
   card.querySelector('[type=submit]').textContent='Save Runner';
   card.querySelector('[type=reset]').textContent='Reset Runner';
  }else pending();
 }else controls.prepend(infoButton(title,[scopeName,guide[service[0]],...help.map(p=>p.textContent)]));
 help.forEach(p=>p.remove());
 parent.append(card);
 if(fields.length){
  lock(true);
  read().then(data=>{display(data);lock(false);}).catch(()=>status.textContent='Could not load settings. Refresh to retry.');
 }
 return card;
}
function renderRuntime(id){
 const area=$('runtimeServices');
 area.replaceChildren();
 if(id==='reporting'){
  window.AutoPMReports.settings(area,api,projectId,featureId);
  return;
 }
 if(workspace&&id==='design'){
  const design=id==='design';
  const panel=document.createElement('section');
  panel.className='prefCard';
  panel.innerHTML=design?
   '<h3>Project design connections</h3><p>In Project Settings, open Integrations Manager and select Design. Verify access in the feature that will use it.</p><a href="#projects">Open projects</a>':
   '<h3>Feature reports</h3><p>Choose a feature to create or open its reports. Reports use your existing feature access.</p><a href="#reports">Open reports</a>';
  if(design)for(const name of ['Penpot','Figma','Storybook']){
   const row=document.createElement('div');
   row.className='probeRow';
   row.textContent=name;
   row.append(Object.assign(document.createElement('strong'),{textContent:'Configured per project'}));
   panel.lastChild.before(row);
  }
  const target=document.createElement('select'),link=panel.lastChild;
  target.setAttribute('aria-label',design?'Project':'Feature');
  target.add(new Option(design?'Choose a project':'Choose a feature',''));
  target.disabled=true;
  link.before(target);
  area.append(panel);
  api(design?'/api/projects':'/api/features?reporting=1').then(rows=>{
   for(const row of rows){
    if(design&&(row.archivedAt||row.canManage===false))continue;
    target.add(new Option(row.name,design?row.projectId:row.id));
   }
   if(target.length===1){
    target.options[0].textContent=design?'No manageable projects':'No accessible features';
    return;
   }
   target.disabled=false;
   const fallback=link.getAttribute('href'),label=link.textContent;
   target.onchange=()=>{
    link.href=target.value?fallback+'/'+encodeURIComponent(target.value)+(design?'/project-settings':''):fallback;
    link.textContent=design&&target.value?'Open Project Settings':label;
   };
  }).catch(()=>{target.options[0].textContent=design?'Could not load projects':'Could not load features';});
  return;
 }
 if(!session.admin){
  if(workspace&&id==='executor')area.append(Object.assign(document.createElement('p'),{textContent:'A workspace administrator manages the Runner and execution defaults.'}));
  return;
 }
 const config=workspace&&runtimeServices[id];
 if(config){
  const [title,checks,fields]=config;
  const values=result=>id==='knowledge'?result.runtime.rag:result.runtime;
  serviceForm(area,title,fields,()=>api('/api/settings?cached=1').then(values),
   body=>api('/api/settings?cached=1',{action:'runtime',runtime:id==='knowledge'?{rag:body}:body}).then(values),checks);
 }
 if(!projectId||featureId||!['workflows','repositories'].includes(id))return;
 const repos=id==='repositories';
 const url='/api/projects/'+encodeURIComponent(projectId)+(repos?'/repositories':'/credentials');
 if(repos){
  const display=data=>({ids:data.repositoryIds.join(', ')});
  const card=serviceForm(area,'Project repositories',[['ids','Repository identifiers','text']],
   ()=>api(url).then(display),body=>api(url,{repositoryIds:body.ids.split(',').map(id=>id.trim()).filter(Boolean)}).then(display));
  card.querySelector('button').onclick=()=>showInfo('Repositories',[scopeName,'Separate owner/repository identifiers with commas. Clearing the list removes all assignments.']);
 }else{
  serviceForm(area,'Project webhooks',[
   ['workspace_path','Workspace path','text'],['feedback_path','Feedback path','text'],
   ['snapshots_path','Snapshots path','text'],['key','Project key','password']
  ],()=>api(url),body=>api(url,body));
 }
}
const guide={
 docs:'Connect a document provider and choose where project pages belong.',
 tracking:'Connect a tracker for stories, work items and status updates.',
 workflows:'Set the n8n server used for workspace automation.',
 design:'Connect design files and reference material.',
 executor:'Connect a development provider, configure the runner and choose how work is routed.',
 research:'Connect research providers, configure search endpoints and set usage limits.',
 repositories:'Assign repositories to their owning project.',
 models:'Connect Ollama for local generation and embeddings.',
 knowledge:'Connect the indexer that makes project files searchable.',
 reporting:'Review the reporting engine and its setup options.',
 observability:'Check the services that collect traces, metrics and model activity.',
 system:'Check the workspace, database and installer before troubleshooting dependent services.'
};
function selectService(next){
 if(next===service&&$('serviceList').querySelector('[aria-pressed=true]'))return;
 if(busy||setup?.busy()||drawer.open||host.querySelector('form[inert]')||
    (host.querySelector('[data-dirty]')&&!confirm('Discard unsaved service changes?'))){
  return;
 }
 service=next;
 updateRoute();
 const [id,title,ids]=service;
 for(const button of $('serviceList').querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.value===id));
 const adapter=dimensions.has(id)&&(!workspace||id!=='design');
 $('connectionPanel').hidden=!adapter;
 $('serviceName').textContent=title;
 const description=workspace?(guide[id]||'Review availability and setup options.'):
  id==='workflows'?'Enter webhook paths without slashes. All features in this project share these credentials.':
  id==='repositories'?guide[id]:scopeName;
 $('aboutService').onclick=()=>showInfo(title,[scopeName,description]);
 $('savedConnections').hidden=workspace||!adapter;
 if(workspace){
  host.dataset.service=id;
  $('aboutService').hidden=['executor','system','observability','design','reporting'].includes(id);
  $('serviceGuided').textContent='Set up '+({docs:'Outline',tracking:'OpenProject',executor:'Runner',workflows:'n8n',models:'Ollama',knowledge:'indexer',research:'search services'}[id]||title);
  $('savedPanel').hidden=true;
  $('scopeNote').hidden=true;
  $('connectionPanel').append($('savedPanel'));
 }
 if(host.querySelector('.serviceBody').getBoundingClientRect().top<0)host.scrollIntoView({block:'start'});

 $('serviceGuided').hidden=!workspace||!session.admin||!['docs','tracking','workflows','models','executor','knowledge','research'].includes(id);
 $('serviceGuided').onclick=()=>openSetup(ids,title);
 renderRuntime(id);
 clearPolicies();
 if(adapter)load().catch(retryLoad);
 else{
  revision++;
  $('unavailable').hidden=true;
 }
}
function renderServices(){
 $('serviceList').replaceChildren();
 const groups={docs:'Services',executor:'Development',models:'Models and search',research:workspace?null:'Search',reporting:'Operations'};
 for(const key of ['docs','tracking','workflows','design','executor','repositories','models','knowledge','research','reporting','observability','system',...services.slice(12).map(item=>item[0])]){
  const entry=services.find(item=>item[0]===key);
  if(!allowed(key))continue;
  if(groups[key])$('serviceList').append(Object.assign(document.createElement('h4'),{textContent:groups[key]}));
  const [id,title]=entry;
  if(workspace&&!session.admin&&!dimensions.has(id)&&id!=='reporting')continue;
  const button=document.createElement('button');
  button.type='button';button.value=id;button.textContent=title;
  button.onclick=()=>selectService(entry);
  $('serviceList').append(button);
 }
 const requested=workspace&&routeParts[2];
 selectService(services.find(item=>item[0]===requested&&allowed(requested)&&(session.admin||dimensions.has(requested)||requested==='reporting'))||service);

}
const projectEndpoint=id=>'/api/projects/'+encodeURIComponent(id)+'/integrations';
const platformEndpoint='/api/integrations/platform';
const endpoint=()=>featureId?'/api/features/'+encodeURIComponent(featureId)+'/integrations':projectId?projectEndpoint(projectId):platformEndpoint;
function fieldRows(){
 $('fields').replaceChildren();
 const descriptor=providers.find(item=>item.id===provider.value);
 for(const field of descriptor?.fields||[]){
  const label=document.createElement('label');
  label.htmlFor='field-'+field.name;
  const secret=field.secret||field.type==='password';
  label.textContent=field.label+(secret&&editing?.credentialRef?' (stored, leave blank to keep)':'');
  const input=document.createElement(field.type==='select'?'select':'input');
  input.id=label.htmlFor;
  input.name=field.name;
  input.required=Boolean(field.required&&!(secret&&editing?.credentialRef));
  if(field.type==='select'){
   for(const option of field.options||[])input.add(new Option(option.label||option,option.value||option));
  }else{
   input.type=secret?'password':field.type;
   input.autocomplete=secret?'new-password':'off';
   input.maxLength=secret?6000:5000;
  }
  if(!secret){
   input.value=(field.name==='baseUrl'?editing?.baseUrl:editing?.config?.[field.name]??editing?.resources?.[field.name])||'';
   if(editing&&!(field.additive&&!Object.hasOwn(editing.resources??{},field.name)))input.disabled=true;
  }
  label.append(input);$('fields').append(label);
 }
}
const drawer=$('connectionDrawer');
function showInfo(title,lines,saved=false){
 $('infoTitle').textContent=title;
 $('infoBody').replaceChildren(...lines.filter(Boolean).map(text=>Object.assign(document.createElement('p'),{textContent:text})));
 if(!workspace)$('savedPanel').hidden=!saved;
 drawer.showModal();
}
$('closeInfo').onclick=()=>drawer.close();
$('aboutService').onclick=()=>showInfo(service[1],[scopeName,workspace?guide[service[0]]:'Changes apply only to this '+(featureId?'feature.':'project.')]);
$('savedConnections').onclick=()=>{
 if(form.dataset.dirty)return announce('Save or discard the draft before managing connections.');
 showInfo('Connections',[scopeName],true);
};
function infoButton(title,lines){
 const button=document.createElement('button');
 button.type='button';button.textContent='Details';
 button.onclick=()=>showInfo(title,lines);
 return button;
}
const saveDraft=form.querySelector('[type=submit]');
let tested=false,originalProvider='';
function invalidate(){
 tested=false;
 const selected=providers.find(item=>item.id===provider.value);
 const remote=selected?.transport==='http';
 $('testDraft').hidden=!!selected&&!remote;
 $('testDraft').disabled=!selected;
 saveDraft.disabled=!selected||remote;
 $('connectionFeedback').textContent=workspace&&remote?'Test connection to enable saving.':'';
}
function edit(connection){
 if(connection&&drawer.open)drawer.close();
 editing=connection;
 $('form-title').textContent='Connection settings';
 $('label').value=connection?.label||'';
 const recommended=workspace?({docs:'docs.outline',tracking:'tracking.openproject'})[service[0]]:null;
 provider.value=originalProvider=connection?.providerId||providers.find(item=>item.id===recommended)?.id||'';
 provider.disabled=Boolean(connection);
 fieldRows();invalidate();delete form.dataset.dirty;
 $('nameRow').hidden=!provider.value;
}
function action(label,callback){
 const button=document.createElement('button');
 button.type='button';button.textContent=label;
 button.addEventListener('click',async()=>{
  if(busy)return;

  button.disabled=true;busy=true;
  try{await callback();}catch(error){announce(error.message);}finally{button.disabled=false;busy=false;}
 });
 return button;
}
function policyActions(panel,save,discard){
 const header=document.createElement('header'),buttons=document.createElement('div');
 header.className='serviceHead';buttons.className='connectionActions';
 save.className='primary';save.textContent='Save Changes';
 const notes=[...panel.querySelectorAll('p')];
 if(workspace&&panel.id==='executor-settings'){
  save.textContent='Save defaults';
  buttons.append(action('Discard changes',discard),save);
 }else{
  buttons.append(infoButton(panel.querySelector('h2').textContent,notes.map(p=>p.textContent)),action('Discard',discard),save);
  notes.forEach(p=>p.remove());
 }
 header.append(panel.querySelector('h2'),buttons);panel.prepend(header);
 panel.oninput=()=>panel.dataset.dirty='true';
}
async function researchSettings(selected,platform=false,saved){
 const host=$('research-settings');
 host.replaceChildren();
 if(!session.admin)return;
 const settings=saved||await api(endpoint()+'?operation='+(platform?'researchPlatform':'researchSettings'));
 if(endpoint()!==selected||service[0]!=='research')return;
 const labels={available:'Allowed providers (comma separated)',mode:'Default mode',provider:'Default provider',minutes:'Maximum minutes',
  searches:'Search requests (two per local round)',modelCalls:'Model calls',iterations:'Iterations',investigation:'Per investigation',daily:'Daily',monthly:'Monthly',
  managedReservation:'Gemini reservation',managedPolicy:'Gemini spending policy',preferred:'Preferred domains',excluded:'Excluded domains',fallback:'Fallback',
  researchModel:'Local research model',synthesisModel:'Local synthesis model'};
 const options={managedPolicy:['disabled','bounded-account'],mode:['standard','web','deep'],provider:['local','research.tavily','research.gemini'],fallback:['none','offer-local']};
 delete host.dataset.dirty;
 host.innerHTML='<h2>Research</h2><p>Use local, research.tavily or research.gemini. Monetary values are thousandths of USD. Zero disables paid calls. Gemini can exceed a reservation. Select bounded-account only after enforcing a separate provider spending bound. This setting acknowledges that external limit. Enter installed model names or leave blank for Web Research.</p>';
 
 host.append(Object.assign(document.createElement('h3'),{textContent:platform?'Platform defaults':'Effective Project settings'}));
 const fields={};
 const sections={minutes:'Usage limits',investigation:'Spending limits',preferred:'Sources and fallback',researchModel:'Local models'};
 for(const [key,name] of Object.entries(labels)){
  if(sections[key])host.append(Object.assign(document.createElement('h4'),{textContent:sections[key]}));
  const label=document.createElement('label');label.textContent=name;
  const field=document.createElement(options[key]?'select':'input');
  if(options[key])for(const option of options[key])field.add(new Option(option,option));
  else field.type=typeof settings[key]==='number'?'number':'text';
  field.value=settings[key]??'';
  if(!platform&&key==='managedReservation')field.disabled=true;
  fields[key]=field;label.append(field);host.append(label);
 }
 policyActions(host,action('Save Changes',async()=>{
  if(endpoint()!==selected)throw Error('Select the Feature again.');
  const values=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.type==='number'?v.valueAsNumber:v.value]));
  await api(endpoint(),{action:'researchSettings',platform,settings:values});
  delete host.dataset.dirty;
  await load();announce('Research settings saved.');
 }),()=>researchSettings(selected,platform,settings));
}


function executionSettings(selected,policy){
 const host=$('executor-settings');
 if(!host||!policy||!session.admin)return;
 delete host.dataset.dirty;
 const element=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
 host.replaceChildren(element('h2','Development execution'));
 const field=(name,options)=>{
  const label=element('label',name);
  const input=document.createElement(options?'select':'input');
  if(options)for(const value of options)input.add(new Option(value.replace('executor.','')||'Inherit',value));
  label.append(input);host.append(label);return input;
 };
 const strategy=field('Strategy',['','local','hybrid','hosted']);
 const executor=field('Default executor',['',...policy.providers]);
 const model=field('CLI model');
 strategy.value=policy.current.strategy;executor.value=policy.current.provider;model.value=policy.current.model;
 const names={native:'Native',opencode:'OpenCode',codex:'Codex','claude-code':'Claude Code',antigravity:'Antigravity','github-copilot':'GitHub Copilot'};
 const displayName=id=>names[id?.replace('executor.','')]||id;
 if(workspace){
  $('runtimeServices').before(host);
  for(const option of strategy.options)option.textContent=option.value?option.value[0].toUpperCase()+option.value.slice(1):'Hybrid (platform default)';
  executor.options[0].textContent='Native (platform default)';
  const choices=element('div','');
  choices.className='executorChoices';
  choices.setAttribute('role','group');
  choices.setAttribute('aria-label','Default executor');
  for(const option of [...executor.options].slice(1)){
   option.textContent=displayName(option.value);
   const button=action(option.textContent,()=>{
    if(executor.value===option.value)return;
    executor.value=option.value;
    executor.dispatchEvent(new Event('change'));
    executor.dispatchEvent(new Event('input',{bubbles:true}));
   });
   button.dataset.provider=option.value;
   choices.append(button);
  }
  const highlight=()=>{for(const button of choices.children)button.setAttribute('aria-pressed',String(button.dataset.provider===(executor.value||'native')));};
  executor.addEventListener('change',highlight);
  executor.parentElement.after(element('strong','Default executor'),choices);
  executor.parentElement.hidden=true;
  const reset=action('Use platform defaults',()=>{
   strategy.value=executor.value='';
   executor.dispatchEvent(new Event('change'));
   executor.dispatchEvent(new Event('input',{bubbles:true}));
  });
  choices.after(reset);
  highlight();
 }
 const configureModel=()=>{
  model.parentElement.hidden=!['executor.codex','executor.claude-code','executor.antigravity'].includes(executor.value);
  if(model.parentElement.hidden)model.value='';
 };
 executor.onchange=()=>{model.value='';configureModel();};
 configureModel();
 host.append(element('p',(workspace?'Saved defaults · ':'Effective choice · ')+[policy.strategy,workspace?displayName(policy.provider):policy.provider,policy.model].filter(Boolean).join(' · ')),
  element('p','OpenCode uses the approved local development model through Ollama or llama.cpp. External work requires a verified Feature connection.'));
 policyActions(host,action('Save Changes',async()=>{
   if(selected!==endpoint())return;
   await api(selected,{action:'executorSettings',settings:{strategy:strategy.value,provider:executor.value,model:model.value.trim()}});
   delete host.dataset.dirty;
   await load();announce('Execution settings saved.');
  }),()=>executionSettings(selected,policy));
}
function clearPolicies(){
 for(const panel of [$('executor-settings'),$('research-settings')]){
  panel.replaceChildren();delete panel.dataset.dirty;
 }
}
async function load(keepPolicies=false){
 const generation=++revision;
 const retain=keepPolicies||host.querySelector('#research-settings[data-dirty],#executor-settings[data-dirty]');
 if(!retain)clearPolicies();
 const selected=endpoint();
 $('scopeNote').textContent=featureId?'Use a project connection or add a destination for this feature, then verify access.':projectId?'Shared connections are available to features in this project.':'Save and test workspace credentials here.';
 const parent=featureId&&projectId;
 $('fields').replaceChildren();
 form.hidden=true;delete form.dataset.dirty;
 $('savedConnections').disabled=true;
 editing=null;
 $('unavailable').hidden=true;
 announce('');
 $('connections').replaceChildren();
 if(workspace&&(!session.admin||service[0]==='executor'))$('scopeNote').textContent=service[0]==='executor'?'Configure the runner and default execution strategy below.':'Workspace connections require administrator access.';
 if(workspace&&!session.admin)return;
 let result;
 try{result=await api(selected);}catch(error){if(generation!==revision||selected!==endpoint())return;throw error;}
 if(generation!==revision||selected!==endpoint())return;
 if(!retain&&service[0]==='executor')executionSettings(selected,result.execution);
 if(!retain&&!featureId&&service[0]==='research')void researchSettings(selected,selected===platformEndpoint,result.research).catch(()=>{if(generation===revision)announce('Research policy unavailable.');});
 providers=(workspace&&service[0]==='executor'?[]:result.providers).filter(item=>belongs(item.id));
 connections=result.connections.filter(item=>belongs(item.providerId));
 const missing=(result.missing||[]).filter(belongs);
 provider.replaceChildren(new Option('Choose a provider',''),...providers.map(item=>new Option([item.label||item.name||item.id,item.edition].filter(Boolean).join(' · '),item.id)));
 $('missing').replaceChildren(...missing.map(id=>Object.assign(document.createElement('li'),{textContent:id})));
 $('unavailable').hidden=!missing.length;
 for(const connection of connections){
  const item=document.createElement('li');
  const descriptor=providers.find(entry=>entry.id===connection.providerId);
  item.textContent=connection.label+' · '+(descriptor?.label||connection.providerId)+' · '+connection.status;
  if(session.admin&&descriptor&&(selected===platformEndpoint||(!featureId&&['research','docs','tracking'].includes(service[0])))){
   if(connection.check?.message)item.append(' · '+connection.check.message);
   if(connection.status!=='disabled')item.append(action('Test connection',async()=>{
    const check=await api(selected,{action:'probe',connectionId:connection.connectionId});
    if(selected===platformEndpoint||service[0]==='research')await load(true);
    announce(check.message||'');
   }));
  }
  if(connection.check?.error?.message)item.append(' · '+connection.check.error.message);
  if(connection.providerId.startsWith('executor.')&&connection.check?.data){
   const {version,authentication,model}=connection.check.data;
   item.append(' '+[version,authentication,model].filter(Boolean).join(' / '));
  }
  if(connection.status==='verified')item.setAttribute('data-verified','true');
  if(connection.status==='error')item.append(' · Check credentials and resource permissions, then verify again.');

  if(featureId&&connection.config?.projectResources)item.append(' · Inherited from Project');
  if(session.admin&&connection.status!=='disabled'&&(!featureId||!connection.config?.projectResources)){
   const editButton=document.createElement('button');editButton.textContent='Edit';
   editButton.type='button';
   editButton.onclick=()=>{if(!form.dataset.dirty||confirm('Discard unsaved connection changes?'))edit(connection);};
   item.append(editButton);
  }
  if(session.admin&&featureId&&connection.status!=='disabled')item.append(action('Verify',async()=>{
   const verification=await api(endpoint(),{action:'verify',connectionId:connection.connectionId});
   await load();announce(verification.data?.mode==='link-only'?'Link saved. Connected design evidence is unavailable.':'Selected resource verified.');
  }));
  if(session.admin&&connection.status!=='disabled'&&(!featureId||!connection.config?.projectResources))item.append(action('Disable',async()=>{
   if(!window.confirm('Disable '+connection.label+' for '+scopeName+'?'))return;
   await api(endpoint(),{action:'disable',connectionId:connection.connectionId});
   await load();announce('Connection disabled.');
  }));
  const summary=document.createElement('div'),controls=document.createElement('div');
  controls.className='connectionActions';
  for(const child of [...item.childNodes])(child.nodeName==='BUTTON'?controls:summary).append(child);
  item.append(summary,controls);
  $('connections').append(item);
 }
 if(!workspace&&!connections.length&&providers.length)$('connections').append(Object.assign(document.createElement('li'),{textContent:featureId?'No connections bound to this Feature.':'No project connection yet.'}));
 if(workspace&&service[0]!=='executor'){
  $('savedPanel').hidden=!session.admin;
  if(!connections.length)$('connections').replaceChildren(Object.assign(document.createElement('li'),{textContent:'No saved connections.'}));
 }
 $('savedConnections').disabled=false;
 form.hidden=!session.admin||!providers.length;
 if(!form.hidden)edit(null);

 announce('');
 if(parent&&session.admin){
  const inherited=await api(projectEndpoint(parent)).catch(()=>null);
  if(!inherited){
   if(generation===revision&&selected===endpoint())$('connections').append(Object.assign(document.createElement('li'),{textContent:'Project connections unavailable. Select the feature again to retry.'}));
   return;
  }
  if(generation!==revision||selected!==endpoint())return;
  for(const shared of inherited.connections.filter(item=>belongs(item.providerId))){
   if(shared.status==='disabled'||connections.some(c=>c.connectionId===shared.connectionId))continue;
   const li=document.createElement('li');
   li.textContent=shared.label+' · Project authorization required ';
   li.append(action('Use for this Feature',async()=>{
    if(endpoint()!==selected)return;
    await api(projectEndpoint(parent),{action:'bind',featureId:featureId,connectionId:shared.connectionId});
    await load();
   }));
   $('connections').append(li);
  }
 }
}
provider.onchange=()=>{
 if(form.dataset.dirty&&originalProvider&&!confirm('Discard the previous provider fields?')){provider.value=originalProvider;return;}
 originalProvider=provider.value;$('label').value='';fieldRows();invalidate();
 $('nameRow').hidden=!provider.value;
 delete form.dataset.dirty;
};
form.oninput=event=>{if(event.target!==provider){form.dataset.dirty='true';invalidate();}};
$('cancelConnection').onclick=()=>edit(null);
async function submitDraft(test){
 if(busy||!session.admin||!provider.value||!form.reportValidity())return;
 if(!test&&!tested&&!$('testDraft').hidden)return;
 const fields=Object.fromEntries([...$('fields').querySelectorAll('input,select')].filter(input=>!input.disabled&&input.value).map(input=>[input.name,input.value]));
 const selected=endpoint();
 busy=form.inert=true;
 const feedback=$('connectionFeedback');
 feedback.textContent=test?'Testing connection…':'Saving…';
 try{
  const result=await api(selected,{action:test?'testConnection':'save',connectionId:editing?.connectionId,providerId:provider.value,label:$('label').value,fields});
  if(test){
   if(result.ok!==true)throw Error();
   tested=true;saveDraft.disabled=false;feedback.textContent='Connection test passed.';
  }else{
   edit(null);
   try{await load();announce('Connection saved.');}catch(error){retryLoad(error,true);}
  }
 }catch{
  invalidate();feedback.textContent=test?'Connection test failed. Check the fields and credentials.':'Could not save. Check the provider fields and retry.';
 }finally{busy=form.inert=false;}
}
$('testDraft').onclick=()=>submitDraft(true);
form.onsubmit=event=>{event.preventDefault();void submitDraft(false);};
const dialog=$('guidedDialog');
async function openSetup(ids,title){
 if(!workspace||!session.admin||dialog.open)return;
 $('guidedTitle').textContent=title?title+' · Guided Setup':'Guided Setup';
 const target=$('serviceSetup');
 target.textContent='Loading setup…';
 updateRoute('/'+(ids?service[0]:'1'));
 dialog.showModal();
 const request=new AbortController();
 dialog.onclose=()=>{
 updateRoute();
  request.abort();
  if(setup)window.AutoPMToolSetup.dispose();
  setup=null;
  target.replaceChildren();
 };
 try{
  const initial=await setupApi('tool-setup');
  if(request.signal.aborted||!host.isConnected)return;
  if(!initial.canManage)throw Error('Installation administration is required.');
  const tools=new Set(ids);
  for(const id of tools){
   for(const dependency of initial.tools.find(tool=>tool.id===id)?.dependencies||[])tools.add(dependency);
  }
  setup=window.AutoPMToolSetup.mount(target,{api:setupApi,initial,user:session.login,
   guided:true,onExit:()=>{dialog.close();location.reload();},toolIds:ids&&[...tools],rootIds:ids});
 }catch(error){
  if(!request.signal.aborted)target.textContent=error.message+' Close and reopen Guided Setup to retry.';
 }
}
$('closeGuided').onclick=()=>dialog.close();
const resumeSetup=routeParts[3];
if(workspace&&session.admin){
 const global=$('globalGuided');
 host.closest('.settingsWorkspace')?.querySelector('.settingsButtonRow')?.append(global);
 global.hidden=false;
 global.onclick=()=>openSetup();
 
}
renderServices();
if(workspace&&session.admin&&resumeSetup){
 if(resumeSetup==='1')void openSetup();
 else if(resumeSetup===service[0]&&!$('serviceGuided').hidden)void openSetup(service[2],service[1]);
}
};

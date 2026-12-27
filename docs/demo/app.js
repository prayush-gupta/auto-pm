'use strict';
/* Sidebar interactions for the supplied design. Application data stays in app.js. */
(()=>{
 const rail=document.getElementById('applicationSidebar'),toggle=document.getElementById('toggleRail');
 const opener=document.getElementById('openRail'),backdrop=document.getElementById('railBackdrop');
 if(!rail||!toggle||!opener||!backdrop)return;
 const mobile=matchMedia('(max-width:767px)');
 const svg=path=>'<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">'+path+'</svg>';
 const grip=document.createElement('div');
 grip.id='railResize';
 grip.tabIndex=0;
 grip.setAttribute('role','separator');
 grip.setAttribute('aria-orientation','vertical');
 grip.setAttribute('aria-label','Resize sidebar');
 grip.title='Drag to resize or double-click to reset';
 grip.setAttribute('aria-valuemin','216');
 rail.append(grip);
 let preferred=320;
 try{preferred=Number(localStorage.getItem('autopm.sidebar.width'))||320;}catch{}
 function resizeRail(width){
  const max=Math.min(480,Math.floor(innerWidth*.42));
  const value=Math.max(216,Math.min(Math.max(216,max),Math.round(width??preferred)));
  document.body.style.setProperty('--sidebar-w-expanded',value+'px');
  grip.setAttribute('aria-valuenow',value);
  grip.setAttribute('aria-valuemax',Math.max(216,max));
  if(width!==undefined)preferred=value;
 }
 function remember(){try{localStorage.setItem('autopm.sidebar.width',preferred);}catch{}}
 grip.onpointerdown=e=>{if(e.button===0){grip.setPointerCapture(e.pointerId);e.preventDefault();}};
 grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))resizeRail(e.clientX);};
 grip.onlostpointercapture=remember;
 grip.ondblclick=()=>{resizeRail(320);remember();};
 grip.onkeydown=e=>{
  if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
  e.preventDefault();
  resizeRail(Number(grip.getAttribute('aria-valuenow'))+(e.key==='ArrowLeft'?-16:16));
  remember();
 };
 window.addEventListener('resize',()=>resizeRail());
 resizeRail();
 let collapsed=false,drawerOpen=false;
 try{collapsed=localStorage.getItem('autopm.sidebar.collapsed')==='true';}catch{}
 function syncSidebar(){
  const compact=collapsed&&!mobile.matches;
  document.body.classList.toggle('railCollapsed',compact);rail.classList.toggle('is-collapsed',compact);
  document.body.classList.toggle('railDrawerOpen',drawerOpen&&mobile.matches);
  backdrop.hidden=!drawerOpen||!mobile.matches;
  const label=mobile.matches?'Close navigation':compact?'Expand sidebar':'Collapse sidebar';
  toggle.setAttribute('aria-label',label);toggle.title=label;
  toggle.setAttribute('aria-expanded',String(mobile.matches?drawerOpen:!compact));opener.setAttribute('aria-expanded',String(drawerOpen));
  toggle.innerHTML=svg(mobile.matches?'<path d="m18 6-12 12M6 6l12 12"/>':'<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="'+(compact?'m14 9 3 3-3 3':'m16 15-3-3 3-3')+'"/>');
  rail.inert=mobile.matches&&!drawerOpen;
  document.querySelector('.shell').inert=mobile.matches&&drawerOpen;
  document.querySelector('.mobile-topbar').inert=mobile.matches&&drawerOpen;
 }
 function closeDrawer(restore=true){drawerOpen=false;syncSidebar();if(restore&&mobile.matches)opener.focus();}
 toggle.onclick=()=>{if(mobile.matches){closeDrawer();return;}collapsed=!collapsed;try{localStorage.setItem('autopm.sidebar.collapsed',String(collapsed));}catch{}syncSidebar();};
 opener.onclick=()=>{drawerOpen=true;syncSidebar();toggle.focus();};
 backdrop.onclick=()=>closeDrawer();
 rail.addEventListener('click',event=>{if(event.target.closest('a[href]')&&mobile.matches)closeDrawer();});
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'){
   if(drawerOpen){event.preventDefault();closeDrawer();}
  }
  if(event.key==='Tab'&&drawerOpen&&mobile.matches){
   const targets=[...rail.querySelectorAll('a,button,summary,input,select')].filter(n=>!n.hidden&&n.getClientRects().length&&!n.disabled);
   const first=targets[0],last=targets[targets.length-1];
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  }
 });
 mobile.addEventListener('change',()=>{drawerOpen=false;syncSidebar();});
 window.addEventListener('hashchange',()=>{if(drawerOpen)closeDrawer();});
 window.addEventListener('autopm-session-changed',()=>{if(drawerOpen)closeDrawer(false);});
 syncSidebar();
})();

/* End sidebar interactions. */
const el=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const states={chat:'Intake chat',creating:'Creating Outline pages',review:'Documentation review',feedback:'Changes requested',planning:'Planning developer stories',structure_review:'Structure needs review',publishing:'Publishing backlog',published:'Backlog published'};
const isIntake=p=>['chat','creating'].includes(p.state);
const hasBootstrapRun=p=>Boolean(p?.bootstrapEnabled&&(p.content?.bootstrap?.runId||p.content?.foundationExecution));
function requiresFoundationSetup(project){
 const approved=project?.content?.bootstrap?.approvedArtifacts;
 return Boolean(project?.bootstrapEnabled&&!approved?.['stack-manifest']);
}
function planningLandingStep(project,saved){
 if(requiresFoundationSetup(project))return 0;
 return Number.isInteger(saved)&&saved>=0&&saved<5?saved:project.publicationMode==='incremental'?1:0;
}
const intakeScreenAllowed=(p,view)=>['Chat','Settings','Work Packages','Activity Log','Live Execution'].includes(view)||(view==='Execution'&&hasBootstrapRun(p));
function projectScreen(p,view,kind){
 if(['project-chat','project-intelligence'].includes(view))view='chat';
 if(p&&view==='live-execution')return 'Live Execution';
 if(p&&view==='activity-log')return 'Activity Log';
 if(p&&view==='work-packages')return 'Work Packages';
 if(p&&(view==='settings'||view==='credentials'))return 'Settings';
 if(p&&view==='foundation'&&p.bootstrapEnabled)return 'Work Packages';
 if(p&&view==='execution')return 'Live Execution';
 return p&&!isIntake(p)?(tabs.find(s=>slug(s)===view)||({projects:'Documentation',settings:'Settings'}[kind])||'Chat'):'New feature';
}
const btn=(id,title,primary=false)=>'<button id="'+id+'" class="'+(primary?'primary':'')+'">'+esc(title)+'</button>';
const section=(title,inner)=>'<section><h2>'+esc(title)+'</h2>'+inner+'</section>';
const link=(url,title)=>'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+esc(title)+'</a>';
const details=(title,body)=>'<details><summary>'+esc(title)+'</summary>'+body+'</details>';
const icon=paths=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+paths+'</svg>';
const resumeIcon=icon('<path d="M9 5l11 7-11 7z"/>');
const firstMessage=messages=>messages?.find(m=>m.role==='user'&&m.content?.trim())?.content;
function chatReference(value,fallback){
 const title=String(value??'').replace(/\s+/g,' ').trim();
 return title.length>76?title.slice(0,73).trimEnd()+'…':title||fallback;
}
function historyEntry(title,at,control='',messages){
 const name='<span class="historyName" title="'+esc(title)+'">'+esc(title)+'</span>';
 const date=at?'<time datetime="'+esc(at)+'" title="'+esc(new Date(at).toLocaleString())+'">'+esc(new Date(at).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'}))+'</time>':'';
 const heading=messages
  ?'<details><summary>'+name+date+'</summary>'+messages.map(chatTurn).join('')+'</details>'
  :'<div class="historyHeading">'+name+date+'</div>';
 return '<div class="historyEntry'+(control?' hasResume':'')+'">'+heading+control+'</div>';
}
function markdown(value){
 const inline=text=>esc(text).replace(/(\*\*|__)(.+?)\1|(\*|_)([^\s].*?)\3/g,(_,bold,strong,italic,em)=>bold?'<strong>'+strong+'</strong>':'<em>'+em+'</em>');
 const html=[];
 let list='',paragraph=[];
 function flush(){
  if(paragraph.length){html.push('<p>'+paragraph.map(inline).join('<br>')+'</p>');paragraph=[]}
  if(list){html.push('</'+list+'>');list=''}
 }
 for(const line of String(value??'').split(/\r?\n/)){
  const heading=line.match(/^(#{1,6})\s+(.+)$/);
  const item=line.match(/^\s*(?:([-*+])|\d+[.)])\s+(.+)$/);
  if(item){
   const tag=item[1]?'ul':'ol';
   if(list!==tag){flush();html.push('<'+tag+'>');list=tag}
   html.push('<li>'+inline(item[2])+'</li>');
  }else{
   if(list||heading||!line.trim())flush();
   if(heading){const tag='h'+Math.min(heading[1].length+1,6);html.push('<'+tag+'>'+inline(heading[2])+'</'+tag+'>')}
   else if(line.trim())paragraph.push(line);
  }
 }
 flush();
 return '<div class="chatMarkdown">'+html.join('')+'</div>';
}
const message=m=>'<div class="msg '+(m.role==='user'?'human':'')+'"><strong>'+ (m.role==='user'?'You':'Auto-PM')+'</strong>'+(m.role==='user'?'\n'+esc(m.content):markdown(m.content))+'</div>';
const chatTurn=m=>message(m)+(m.attachments||[]).map(f=>'<small class="attachmentName">'+esc(f.name)+'</small>').join('')+
 ((m.projectSources||[]).length?'<details class="projectChatSources"><summary>Project sources ('+m.projectSources.length+')</summary>'+m.projectSources.map(source=>'<article><strong>'+esc(source.title||source.file)+'</strong><p>'+esc(source.source||'')+'</p><p>'+esc(source.excerpt)+'</p>'+(source.url&&/^(https?:\/\/|\/(?!\/))/.test(source.url)?link(source.url,'Original source'):'')+'</article>').join('')+'</details>':'');
function providerLink(provider,section,value,title){
 const base=session?.publicOrigins?.[provider];
 const id=String(value??'');
 if(!base||!id||id==='.'||id==='..')return esc(title);
 return link(base+'/'+section+'/'+encodeURIComponent(id),title);
}
function outlineLink(value,title){
 try{
  const path=new URL(value,'https://relative.invalid').pathname;
  const match=path.match(/^\/doc\/([^/]+)$/);
  if(match)return providerLink('outline','doc',decodeURIComponent(match[1]),title);
 }catch{}
 return esc(title);
}
const docLink=(p,d)=>{const source=(p.content.review||[]).find(x=>x.id===d.id);return outlineLink(source?.url||'/doc/'+d.id,d.title)};

let current=null,screen='New feature',tab='Review',list=[],snapshot=null,activity=[],profile=null,session=null,users=[],ragStatus=null,appSettings=null,busy=false,sequence=0;
  const tabs=['Live Execution','Reports','Chat','Documentation','Work Packages','Activity Log','Settings'];
const slug=s=>s.toLowerCase().replace(/ /g,'-');
const dest=(p,view=p.state==='documentation'?'Documentation':'Chat')=>'#feature/'+p.id+'/'+slug(view);
const isModelLaneQuarantine=error=>error.code==='MODEL_LANE_QUARANTINED'||
 /\b(?:model lane is quarantined|Ollama termination could not be confirmed)\b/i.test(error.message);
async function api(path,body,signal){
 let r;
 for(let attempt=0;attempt<2;attempt++){
  r=await fetch('/api/'+path,body===undefined?{signal}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(body!==undefined||![502,503,504].includes(r.status)||attempt===1)break;
  await r.text(); // Consume the failed read response before retrying. Never replay a write.
 }
 const text=await r.text();let data;
 try{data=JSON.parse(text);}catch{
  throw Object.assign(Error(r.ok?'The server returned an invalid response. Refresh and try again.':'Auto-PM is temporarily unavailable (HTTP '+r.status+'). Retry shortly.'),{status:r.status,code:'INVALID_API_RESPONSE'});
 }
 if(r.status===409&&data.existingId)location.hash='#feature/'+data.existingId+'/documentation';
 if(!r.ok){
  if(r.status===401&&session?.allowed){session=null;window.dispatchEvent(new Event('autopm-session-changed'));queueMicrotask(()=>void route());}
  const error=Object.assign(Error(data.error),{status:r.status,code:data.code,retryable:data.retryable,jobId:data.jobId});
  if(isModelLaneQuarantine(error))showModelLaneAlert();
  throw error;
 }
 return data;
}
async function waitForN8nOperation(projectId,operation,progress,isConnected){
 const path='features/'+projectId+'/n8n-operation/'+operation.operationId;
 while(['queued','running'].includes(operation.state)&&isConnected()){
  progress(operation);
  await new Promise(resolve=>setTimeout(resolve,1500));
  operation=await api(path);
 }
 return operation;
}
async function resolveN8nResult(projectId,result,progress=()=>{},isConnected=()=>true){
 if(!result?.operationId)return result;
 const operation=await waitForN8nOperation(projectId,result,progress,isConnected);
 if(operation.state!=='succeeded')throw Object.assign(Error(operation.error||
  'The operation is unfinished. See project activity for its n8n run.'),{code:operation.code});
 if(operation.result?.projectRef===projectId)return api('features/'+projectId);
 return operation.result;
}
function n8nProgress(element,label){
 return operation=>{
  if(element?.isConnected&&operation.executionUrl)
   element.innerHTML=esc(label)+' '+link(operation.executionUrl,'Open in n8n');
 };
}
const documentationClientEvents=new Map();
function recordDocumentationFailure(project,operation,error){
 if(!project)return;
 const entries=documentationClientEvents.get(project.id)??[];
 entries.unshift({id:'local-'+crypto.randomUUID(),at:new Date().toISOString(),actor:session?.login||'Browser',
  action:'Documentation request failed',detail:{operation,error:error.message}});
 documentationClientEvents.set(project.id,entries.slice(0,20));
}
function on(id,fn){if(el(id))el(id).onclick=fn}
const progressIcon='<span class="progressSpinner" aria-hidden="true"></span>';
let dashboardWork=null;
function showProgress(label){
 const status=el('status');
 status.textContent=label;
 if(label)status.insertAdjacentHTML('afterbegin',progressIcon);
}
async function work(label,fn,{allowQueuedAnswers=false,preserveFormOnError=false}={}){
 if(busy)return;busy=true;
 const documentationProject=screen==='Documentation'?current:null;
 if(screen==='Documentation'&&el('dashboardActivity')){
  dashboardWork={projectId:current.id,label};
  el('status').textContent='';
  renderDashboardActivity();
 }else showProgress(label);
 document.querySelectorAll(allowQueuedAnswers?'button:not([data-queue-answer]):not([data-project-stop])':'button:not([data-project-stop])').forEach(b=>b.disabled=true);
 try{await fn();el('status').textContent='';}catch(e){
  if(documentationProject)recordDocumentationFailure(documentationProject,label,e);
  if(current){try{current=await api('features/'+current.id);if(!preserveFormOnError){
   if(current.state==='documentation'&&screen==='New feature')location.hash=dest(current,'Documentation');
   else render();
  }}catch{}}
  el('status').textContent=documentationProject?'':e.message;
 }
 finally{busy=false;dashboardWork=null;renderProjectStop();renderDashboardActivity();document.querySelectorAll('button:not([data-unavailable]):not([data-project-stop])').forEach(b=>b.disabled=false)}
}

// Setup can outlive its HTTP request or continue as a queued operation.
function followDocumentationStart(project){
 const hash=location.hash;
 let stopped=false,timer;
 const here=()=>current?.id===project.id&&location.hash===hash;
 async function check(){
  if(stopped||!here())return;
  try{
   const saved=await api('features/'+project.id);
   if(stopped||!here())return;
   if(saved.state==='documentation'){
    location.hash=dest(saved,'Documentation');
    return;
   }
  }catch{} // The original setup request reports terminal errors.
  if(!stopped&&here())timer=setTimeout(check,2500);
 }
 timer=setTimeout(check,1200);
 return {here,stop(){stopped=true;clearTimeout(timer);}};
}

async function action(name,extra,label){
 return work(label,async()=>{
  const project=current;
  const handoff=name==='setup'?followDocumentationStart(project):null;
  try{
  const response=await api('features/'+project.id+'/'+name,{version:project.version,
   publicationEpoch:project.publicationEpoch,n8nRequestId:crypto.randomUUID(),...extra});
  if(name==='gate1'&&extra.integrationConnectionId){
   await route();
   if(response.submitted?.error)throw Error(response.submitted.error.message);
   return;
  }
  const progress=screen==='Documentation'&&el('dashboardActivity')?undefined:n8nProgress(el('status'),label);
  const p=await resolveN8nResult(project.id,response,progress);
  if(handoff&&!handoff.here()){
   if(current?.id===project.id&&screen==='Documentation')await route();
   return;
  }
  if(name==='setup'||(isIntake(current)&&!isIntake(p))){location.hash=dest(p,'Documentation');return}
  current=p;await route();
  }finally{handoff?.stop();}
 },{preserveFormOnError:['settings','intakesettings','modelsettings'].includes(name)});
}

function retryCallFields(call){
 if(!call)return '';
 return '<fieldset data-call-retry><legend>Retry '+esc(call.role)+' · '+esc(call.model)+'</legend>'+
  '<label>Retry method<select name="retryMode"><option value="">Use current settings</option>'+
  '<option value="model">Switch to another model</option><option value="ignore">Ignore the context check and attempt</option>'+
  '<option value="edit">Manually update the input prompt</option></select></label>'+
  '<div data-mode="model" hidden><label>Temporary model<select name="retryModel"></select></label>'+
  '<p>Choosing an API model sends this input to its provider and may incur charges.</p></div>'+
  '<p data-mode="ignore" hidden>Skip the estimated token check once. The server may truncate the prompt or reject the request. Model limits still apply.</p>'+
  '<div data-mode="edit" hidden><label>User input<textarea name="retryInput" rows="16" maxlength="1000000" spellcheck="false"></textarea></label>'+
  '<p>Only this request changes. The system instructions, output format and saved requirements stay in place.</p></div></fieldset>';
}

function setupCallRetry(form,call,p){
 const {retryMode:mode,retryInput:input,retryModel:model}=form.elements;
 if(!mode)return ()=>undefined;
 let loaded=false,readInput;
 const canSwitch=!call.directRunner&&!call.fixedItems;
 const selected=()=>model.value?JSON.parse(model.value):{};
 const warning=form.querySelector('[data-mode=model] p');
 const showWarning=()=>{warning.hidden=mode.value==='edit'&&!selected().source?.match(/^(agent|default)$/);};
 model.onchange=()=>{showWarning();readInput?.refresh?.();};
 mode.onchange=async()=>{
  form.querySelectorAll('[data-mode]').forEach(item=>item.hidden=item.dataset.mode!==mode.value);
  form.elements.feedback.disabled=!!mode.value;
  form.querySelector('[value="assumptions"]').disabled=!!mode.value||!!p.dashboardOperation;
  model.required=mode.value==='model';
  const editingModel=canSwitch&&mode.value==='edit';
  showWarning();
  if(editingModel)form.querySelector('[data-mode="model"]').hidden=false;
  const placeholder=editingModel?'Current model - '+call.model:'Choose a model';
  if(model.options.length)model.options[0].text=placeholder;
  input.required=mode.value==='edit';
  input.disabled=!input.required;
  const reason=form.querySelector('.retryReason');
  if(reason)reason.open=!input.required;
  if(input.required&&!readInput){
   const path=call.retryPath||(p.id?'features/'+p.id+'/model-retries':null);
   readInput=retryJsonEditor(input,call.input,{fixedItems:!!call.fixedItems,model:call.model,runnerBudget:call.runnerBudget,
    models:model,summary:!call.fixedItems&&p.id&&path?.startsWith('features/')?data=>api(path,{mode:"summary",id:call.id,...data}):null,
    estimate:path?data=>api(path,{mode:'estimate',id:call.id,...(canSwitch?selected():{}),...data}):null});
  }
  if((mode.value!=='model'&&!editingModel&&!(input.required&&call.directRunner))||loaded)return;
  loaded=true;
  model.replaceChildren(new Option(placeholder,''));
  const defaults=!call.localOnly&&p.content.settings?.modelDefaults;
  if(defaults?.chatKeyId&&defaults.chat)model.add(new Option(defaults.chat+' · API · Project default',JSON.stringify({source:'default',model:defaults.chat})));
  for(const [role,value] of Object.entries(p.content.settings?.agentModels??{})){
   if(!call.localOnly&&value?.key_id&&value.model)model.add(new Option(value.model+' · API · '+role,JSON.stringify({source:'agent',role,model:value.model})));
  }
  try{
   const result=await api('models?provider=ollama');
   for(const name of result.models??[])if(typeof name==='string')
    model.add(new Option(name+' · Local',JSON.stringify({source:'local',model:name})));
  }catch{
   loaded=false;
   if(!editingModel)model.options[0].text='Local models unavailable. Reselect to retry.';
  }
 };
 return ()=>{
  if(!mode.value)return;
  const retry={id:call.id,mode:mode.value};
  if(mode.value==='model')Object.assign(retry,selected());
  if(mode.value==='edit'&&canSwitch&&model.value)Object.assign(retry,selected(),{switchModel:true});
  if(mode.value==='edit')retry.input=readInput();
  return retry;
 };
}

function retrySubject(item,p){
 const meta=item.call?.subject??{};
 let input;
 try{input=JSON.parse(item.call?.input);}catch{}
 const data=input?.authorized_context?.payload??input??{};
 const key=meta.artifact||(!item.modelOnly&&item.key)||data.key||data.artifactKey||data.artifact_key;
 const text=v=>typeof v==='string'?v.trim().slice(0,160):'';
 const human=v=>text(v).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[._-]+/g,' ').replace(/^./,c=>c.toUpperCase());
 const component=data.component;
 let page='';
 if(typeof key==='string'&&key.includes('/'))page=component?.name&&component.id&&key.endsWith('/'+component.id)?
  component.name+' ('+component.id+')':
  typeof documentationArtifactTitle==='function'?documentationArtifactTitle(key,p.content?.documentation):human(key.split('/').at(-1));
 const story=data.work_package??data.story;
 const work=meta.workPackage||story?.id||data.work_package_id;
 if(!page&&work)page=['Work package '+String(work).slice(0,80),text(story?.title)].filter(Boolean).join(' · ');
 if(!page)page=text(data.page?.title)||text(data.pageTitle)||human(meta.task)||human(item.call?.role);
 const headings=data.reviewSections??data.contract?.headings;
 const section=text(meta.section)||(Array.isArray(headings)&&(data.reviewSections||headings.length===1)?
  headings.map(text).filter(Boolean).join(', '):text(data.section));
 return [page,section].filter(Boolean).join(' — ');
}
function openRetryMenu(p,items,submit,cancel){
 if(!items.length)return;
 const dialog=document.createElement('dialog');
 dialog.setAttribute('aria-label','Retry options');
 dialog.className='modelRetryDialog';
 dialog.innerHTML='<header><h2>Retry options</h2><button type="button" data-cancel>Cancel</button></header>'+
  '<label>Failed call<select data-target></select></label><form></form>';
 const picker=dialog.querySelector('select'),form=dialog.querySelector('form');
 if(items.length===1){
  picker.parentElement.hidden=true;
  dialog.querySelector('h2').textContent='Retry '+items[0].label;
 }
 items.forEach(({label},i)=>picker.add(new Option(label,String(i))));
 dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();
 let submitted=false;
 dialog.onclose=()=>{
  dialog.remove();
  if(!submitted)cancel?.();
 };
 picker.onchange=()=>{
  const item=items[Number(picker.value)],call=item.call;
  const subject=retrySubject(item,p);
  dialog.querySelector('h2').textContent=subject?'Retry '+subject:items.length===1?'Retry '+item.label:'Retry options';
  if(subject&&call){
   const details=document.createElement('small');
   details.style.cssText='display:block;font-size:14px;font-weight:400;margin-top:3px;color:var(--sub)';
   details.textContent=call.role+' · '+call.model;
   dialog.querySelector('h2').append(details);
  }
  const prepare=!call;
  form.innerHTML=(call?'<details class="retryReason"><summary>Failure details</summary><p class="diagnosticText">'+esc(item.failure)+'</p></details>':'<p class="diagnosticText">'+esc(item.failure)+'</p>')+retryCallFields(call)+
   (prepare?'<button type="submit" value="prepare">Prepare retry options from current inputs</button>':'')+
   '<label>Optional feedback<textarea name="feedback" maxlength="4000" rows="2"></textarea></label>'+
   (item.resumeStage?'<label><input type="checkbox" name="resumeStage" checked> Continue drafting all remaining documentation</label>':'')+
   '<footer><button type="submit" class="primary">Retry this call</button>'+
   '<button type="submit" value="assumptions">Continue with assumptions</button></footer>';
  if(subject&&call)form.querySelector('legend').hidden=true;
  form.elements.feedback.value=item.note||'';
  const retry=setupCallRetry(form,call,p);
  const reason=form.querySelector('.retryReason');
  if(reason)reason.open=true;
  if(call){
   if(call.pinned){
    form.elements.retryMode.querySelector('[value="model"]').textContent='Switch model for this attempt only';
   }
  }
  if(item.modelOnly){
   form.elements.feedback.closest('label').hidden=true;
   form.querySelector('[value="assumptions"]').hidden=true;
  }
  form.onsubmit=event=>{
   event.preventDefault();
   const mode=event.submitter?.value;
   const feedback={key:item.key,only:true,...(form.elements.resumeStage?.checked&&mode!=='prepare'?{resumeDocumentation:true}:{}),note:form.elements.feedback.disabled?undefined:form.elements.feedback.value.trim()||undefined,
    useAssumptions:mode==='assumptions',retry:mode==='prepare'?{mode:'prepare'}:retry()};
   submitted=true;
   dialog.close();
   submit(feedback);
  };
 };
 picker.onchange();
 document.body.append(dialog);
 dialog.showModal();
 return dialog;
}

let retryWatch,sessionRetryWatch;
function watchModelRetries(p){
 if(retryWatch?.project===p?.id)return;
 retryWatch?.stop();
 retryWatch=null;
}
function watchRetryPath(path,p){
 let timer,dialog,stopped=false;
 const watcher={project:p?.id,stop(){
  stopped=true;
  clearTimeout(timer);
  dialog?.close();
 }};
 async function poll(){
  if(stopped)return;
  try{
   if(document.hidden||(p&&current?.id!==p.id))return;
   const {calls}=await api(path);
   if(stopped||(p&&current?.id!==p.id))return;
   if(dialog?.open){
    if(!calls.some(c=>c.id===dialog.dataset.callId))dialog.close();
    return;
   }
   if(!calls?.length||document.querySelector('.modelRetryDialog[open]'))return;
   const call={...calls[0],retryPath:path};
   const send=async answer=>{
    if(stopped)return;
    try{await api(path,{...answer,id:call.id});}
    catch(error){if(answer.mode!=='cancel')alert(error.message);}
   };
   dialog=openRetryMenu(p?current:{content:{}},[{key:call.id,label:call.role+' · '+call.model,call,modelOnly:true,
    failure:call.failure+' Choose before '+new Date(call.expires).toLocaleTimeString()+' to continue this workflow.'}],
    feedback=>send(feedback.retry||{mode:'same'}),()=>send({mode:'cancel'}));
   dialog.dataset.callId=call.id;
  }catch(error){
   if([401,403,404].includes(error.status))stopped=true;
  }finally{if(!stopped)timer=setTimeout(poll,3500);}
 }
 void poll();
 return watcher;
}

function bindArtifactRetries(b,p,keys,generateArtifacts){
 const r=p.content.documentation;
 const buttons=[...b.querySelectorAll('[data-failed-artifact]')];
 const entries=buttons.map(button=>{
  const key=keys[button.dataset.failedArtifact];
  const call=r.retryCalls?.[key],prepared=p.preparedRetryInputs?.[key];
  return {key,resumeStage:r.status==='generating',label:artifactTitle(key),call:prepared?{...call,input:prepared}:call,
   failure:prepared?'The previous request included full designs. This retry uses the current summarized input. Previous failure: '+r.failures[key]:r.failures[key],note:r.comments?.[key]};
 });
 const open=items=>openRetryMenu(p,items,feedback=>void action('generate',{feedback},
  feedback.retry?.mode==='prepare'?'Preparing the next input for retry.':'Retrying '+artifactTitle(feedback.key)));
 buttons.forEach((button,i)=>button.onclick=()=>open([entries[i]]));
 const generate=b.querySelector('#generate');
 if(generate)generate.onclick=r.status==='generating'&&p.dashboardProgress?.batchRunnable===false?
  ()=>open(entries):generateArtifacts;
 if(generate&&entries.length&&p.dashboardProgress?.batchRunnable!==false){
  const button=document.createElement('button');
  button.type='button';
  button.textContent='Retry failed artifact';
  button.setAttribute('aria-haspopup','dialog');
  button.disabled=generate.disabled;
  button.onclick=()=>open(entries);
  generate.after(button);
 }
}

function artifactReviewFindings(findings){
 return findings?.length?'<p>Automated review findings for your decision</p><ul>'+
  findings.map(finding=>'<li>'+esc(finding)+'</li>').join('')+'</ul>':'';
}
function documentationArtifactTitle(key, run) {
 if(key==='validation/report')return 'Validation Report';
  if(run?.stagedPages?.[key])return run.stagedPages[key].title;
  const parts = key.split('/');
  const slug = parts.at(-1).replace(/\.json$/i, '');
  if (parts[0] === 'technical' && parts[1] === 'lld') {
    const versions = run?.artifacts?.['technical/hld'];
    const approved = run?.approved?.['technical/hld'];
    const components = versions?.[approved - 1]?.data ?? versions?.at(-1)?.data;
    const component = Array.isArray(components) && components.find(row => row?.id === slug && row.layer === parts[2]);
    const name = typeof component?.name === 'string' && component.name.trim();
    return name ? name + ' (' + slug + ')' : 'Low-Level Design (' + slug + ')';
  }
  if (parts[0] === 'functional' && parts[1] === 'features') {
    const register = 'thesis/features';
    const versions = run?.artifacts?.[register];
    const features = versions?.[run?.approved?.[register] - 1]?.data ?? versions?.at(-1)?.data;
    const name = Array.isArray(features) && features.find(feature => feature.id === slug)?.name;
    if (typeof name === 'string' && name.trim()) {
      return name.trim().replace(/(^|\s)(\p{L})/gu, (_, space, letter) => space + letter.toUpperCase());
    }
    return 'Feature ' + slug;
  }
  const names = {api:'API', hld:'High-Level Design', lld:'Low-Level Design', qa:'QA', ux:'UX', ui:'UI', rag:'RAG'};
  return slug.split(/[-_\s]+/).map(word =>
    names[word.toLowerCase()] || word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

function artifactTitle(key){
 return documentationArtifactTitle(key,current?.content?.documentation);
}
function hasPendingDraftAssumptions(project,key,body){
 const cited=new Set(body.match(/\bAS-\d+\b/g)||[]);
 return (project.content.assumptions||[]).some(item=>item.origin==='llm'&&item.reviewStatus!=='approved'&&
  !item.retired&&!item.superseded_by&&(item.artifact_key===key||cited.has(item.evidence_id)));
}
function pendingAssumptionCount(project){
 return (project.content.assumptions??[]).filter(item=>
  item.origin==='llm'&&item.reviewStatus!=='approved'&&!item.retired&&!item.superseded_by).length;
}
function assumptionReviewLabel(count){
 return count?'Assumptions ('+count+' to review)':'Assumptions';
}
function updateAssumptionReviewCount(project){
 const count=pendingAssumptionCount(project);
 const trigger=el('showAssumptionReview');
 const status=el('assumptionReviewCount');
 if(trigger)trigger.textContent=assumptionReviewLabel(count);
 if(status){
  status.textContent=count?count+' pending review':'';
  status.hidden=!count;
 }
 return count;
}
function applyAssumptionApproval(updated,projectId,body){
 if(current?.id!==projectId||current.version>updated.version)return;
 current=updated;
 if(screen!=='Documentation'||el('body')!==body||!body.isConnected)return;
 const panel=el('assumptionReviewPanel');
 const wasOpen=panel?.open;
 const scrollTop=panel?.querySelector('.assumptionList')?.scrollTop??0;
 if(wasOpen)panel.close();
 renderDocumentation(updated,body);
 if(wasOpen){
  const refreshed=el('assumptionReviewPanel');
  refreshed.showModal();
  refreshed.querySelector('.assumptionList').scrollTop=scrollTop;
 }
}
function assumptionsSection(p){
 const active=[],archived=[];
 const renderAssumption=(item,history)=>details(item.evidence_id+' '+item.title,
   '<p>'+esc(item.snippet)+'</p><p class="muted">'+esc((item.origin==='llm'?'AI-proposed · ':'')+(item.artifact_key?artifactTitle(item.artifact_key):'Project-wide'))+'</p>'+
   (item.url?'<div class="evidenceEntryActions">'+link(item.url,'Source')+'</div>':'')+
   (history?'<p class="muted">'+(item.superseded_by?'Superseded by '+esc(item.superseded_by):'Retired')+'</p>':
    '<p>Reference this assumption in documentation with <code>[Assumption '+esc(item.evidence_id)+']</code>.</p>'+
    '<div class="evidenceEntryActions"><button data-revise-assumption="'+esc(item.evidence_id)+'">Revise</button>'+
    '<button data-retire-assumption="'+esc(item.evidence_id)+'">Retire</button></div>'));
 for(const item of (p.content.assumptions||[]).slice().reverse()){
  if(item.retired||item.superseded_by)archived.push(renderAssumption(item,true));
  else active.push(renderAssumption(item,false));
 }
 return '<section class="evidenceSection" aria-labelledby="assumptionsHeading">'+
  '<h2 id="assumptionsHeading">Assumptions</h2><div class="evidenceGroups">'+
  (active.join('')||'<p class="muted">No active assumptions.</p>')+
  details('Archive ('+archived.length+')','<h3>Historical assumptions</h3><div class="evidenceGroups">'+
   (archived.join('')||'<p class="muted">No historical assumptions yet.</p>')+'</div>')+
  '</div></section>';
}

function evidenceEditor(keys=[]){
 return '<section class="evidenceSection"><div class="evidenceGroups">'+
  '<details id="evidenceEditor"><summary>Add evidence or assumption</summary>'+
  '<form id="evidenceForm" class="evidenceFields">'+
  '<label>Type<select id="evidenceType"><option value="evidence">Evidence</option>'+
  '<option value="assumption">Assumption</option></select></label>'+
  '<label>Title<input id="evidenceTitle" required maxlength="180"></label>'+
  '<label>Affected artifact<select id="evidenceArtifact"><option value="">Project-wide</option>'+
  [...new Set(keys)].filter(key=>key!=='validation/report').map(key=>'<option value="'+esc(key)+'">'+esc(artifactTitle(key))+'</option>').join('')+'</select></label>'+
  '<label class="evidenceWide"><span id="evidenceUrlLabel">Source URL (required)</span>'+
  '<input id="evidenceUrl" type="url" required maxlength="1500"></label>'+
  '<label class="evidenceWide"><span id="evidenceNotesLabel">Evidence notes</span>'+
  '<textarea id="evidenceNotes" required maxlength="2000"></textarea></label>'+
  '<div class="artifactActions evidenceWide">'+btn('saveEvidence','Add evidence',true)+
  '<button id="cancelEvidenceRevision" type="button" hidden>Cancel revision</button></div></form></details></div></section>';
}

function evidenceSection(p){
 const evidence=p.content.researchJournal?.evidence||[];
 const pending=p.content.unresolvedResearch||[];
 return '<section class="evidenceSection"><h2>Evidence</h2><div class="evidenceGroups">'+
  (pending.length?details('Pending research',pending.map(item=>
   '<p>'+esc((item.key?artifactTitle(item.key)+' · ':'')+(item.reasons?.join('; ')||item.reason||''))+'</p>').join('')):'')+
  (evidence.length?details('Confirmed findings ('+evidence.length+')',evidence.map(item=>details(item.evidence_id+' '+item.title,
   '<p>'+esc(item.snippet)+'</p>'+
   '<div class="evidenceEntryActions">'+link(item.url,'Source')+
   (item.retired||item.superseded_by?'<small>Historical evidence</small>':'<button data-evidence="'+esc(item.evidence_id)+'">Revise</button><button data-retire="'+esc(item.evidence_id)+'">Retire</button>')+
   '</div>')).join('')):'<p class="muted">No evidence recorded yet.</p>')+
  '</div></section>';
}

function bindEvidenceEditor(p,container){
 const editor=el('evidenceEditor'),summary=editor.querySelector('summary'),form=el('evidenceForm');
 const type=el('evidenceType'),title=el('evidenceTitle'),url=el('evidenceUrl');
 const notes=el('evidenceNotes'),artifact=el('evidenceArtifact');
 const save=el('saveEvidence'),cancel=el('cancelEvidenceRevision');
 let evidenceId;
 function updateFields(){
  const isEvidence=type.value==='evidence';
  url.required=isEvidence;
  el('evidenceUrlLabel').textContent='Source URL ('+(isEvidence?'required':'optional')+')';
  el('evidenceNotesLabel').textContent=isEvidence?'Evidence notes':'Assumption';
  save.textContent=evidenceId?'Save '+type.value+' revision':'Add '+type.value;
 }
 type.onchange=updateFields;
 for(const [kind,records,revise,retire] of [
  ['evidence',p.content.researchJournal?.evidence||[],'evidence','retire'],
  ['assumption',p.content.assumptions||[],'revise-assumption','retire-assumption']
 ]){
  container.querySelectorAll('[data-'+revise+']').forEach(button=>button.onclick=()=>{
   evidenceId=button.getAttribute('data-'+revise);
   const item=records.find(record=>record.evidence_id===evidenceId);
   type.value=kind;
   type.disabled=true;
   title.value=item.title;
   url.value=item.url||'';
   notes.value=item.snippet;
   if(item.artifact_key&&!Array.from(artifact.options).some(option=>option.value===item.artifact_key)){
    artifact.add(new Option(artifactTitle(item.artifact_key),item.artifact_key));
   }
   artifact.value=item.artifact_key||'';
   editor.open=true;
   summary.textContent='Revise '+kind;
   cancel.hidden=false;
   updateFields();
   title.focus();
  });
  container.querySelectorAll('[data-'+retire+']').forEach(button=>button.onclick=()=>action(kind,
   {evidenceId:button.getAttribute('data-'+retire),retire:true},'Retiring '+kind+'.'));
 }
 cancel.onclick=()=>{
  evidenceId=undefined;
  form.reset();
  type.disabled=false;
  summary.textContent='Add evidence or assumption';
  cancel.hidden=true;
  updateFields();
  type.focus();
 };
 form.onsubmit=event=>{
  event.preventDefault();
  action(type.value,{evidenceId,title:title.value,url:url.value,snippet:notes.value,artifactKey:artifact.value},'Saving '+type.value+'.');
 };
}

const artifactAnswerText=new Map();
function readArtifactAnswerDraft(key){
 if(artifactAnswerText.has(key))return artifactAnswerText.get(key);
 try{return sessionStorage.getItem(key)??'';}catch{return '';}
}
function writeArtifactAnswerDraft(key,value){
 artifactAnswerText.set(key,value);
 try{
  if(value)sessionStorage.setItem(key,value);
  else sessionStorage.removeItem(key);
 }catch{}
}
const documentationStages=[
 {prefix:'thesis',label:'Thesis'},
 {prefix:'functional',label:'Functional'},
 {prefix:'technical',label:'Technical'},
 {prefix:'pm',label:'Project Management'},
 {prefix:'ux',label:'UX'},
];
const documentationTab=new Map();

function renderResearch(p,b){
 const run=p.content.documentation;
 const reviews=Object.values(p.content.evidenceReviews??{}).filter(item=>item.reason!=='EVIDENCE_EXPIRED');
 const sources=new Map((p.content.researchJournal?.evidence??[]).map(row=>[row.evidence_id,row]));
 b.innerHTML=evidenceEditor([...Object.keys(run?.artifacts||{}),...(run?.manifest||[])])+
  (reviews.length?section('Evidence review','<ul>'+reviews.map(item=>'<li>'+
   esc(item.revision+' · line '+item.claim+' · '+item.evidenceId+' · '+({
    EVIDENCE_MISSING:'Source unavailable',EVIDENCE_RETIRED:'Source retired',
    EVIDENCE_DATE_UNKNOWN:'Source needs a date',
   }[item.reason]??item.reason))+
   (item.replacements?.length?' · Candidate sources '+esc(item.replacements.join(', ')):'')+
   (sources.get(item.evidenceId)?.query?' <button type="button" data-refresh-evidence="'+esc(item.evidenceId)+'">Refresh source</button>':'')+
   '</li>').join('')+'</ul>'):'')+
  evidenceSection(p)+assumptionsSection(p);
 bindEvidenceEditor(p,b);
 b.querySelectorAll('[data-refresh-evidence]').forEach(button=>button.onclick=()=>action('evidence',
  {evidenceId:button.dataset.refreshEvidence,refresh:true},'Refreshing evidence source.'));
}

const expandedDiagramReviews=new Set();
const skippedRefreshChecks=new Map();
function documentationPageGroups(project){
 const run=project.content.documentation;
 const keys=project.documentationOrder??[...new Set([...(run.manifest||[]),...Object.keys(run.approved),...Object.keys(run.stagedPages||{})])];
 return documentationStages.filter(stage=>run.stageVersion===2||stage.prefix!=='ux').map(stage=>({
  ...stage,
  keys:keys.filter(key=>key.startsWith(stage.prefix+'/')||(stage.prefix==='pm'&&key==='validation/report')),
  manualPages:Object.entries(run.manualPages??{}).filter(([,page])=>page.category===stage.prefix),
 }));
}

function documentationReviewPages(run,groups){
 return groups.flatMap(({keys,manualPages})=>[
  ...keys.map(key=>({key,title:documentationArtifactTitle(key,run),documentId:run.exports?.[key],
   approved:Boolean(run.approved[key])})),
  ...manualPages.map(([id,page])=>({key:'manual:'+id,title:page.title,documentId:page.id,approved:Boolean(page.id)})),
 ]);
}

function refreshPageStatus(status,tone=''){
 return '<span class="refreshPageStatus'+(tone?' refreshPageStatus--'+tone:'')+'">'+esc(status)+'</span>';
}

function refreshPageRow(title,status,tone){
 return '<div class="refreshPageRow"><span class="refreshPageTitle">'+esc(title)+'</span>'+refreshPageStatus(status,tone)+'</div>';
}

function renderRefreshGroups(groups,items,render){
 const remaining=new Map(items);
 const grouped=groups.map(({label,keys})=>({
  label,rows:keys.filter(key=>remaining.has(key)).map(key=>{
   const item=remaining.get(key);
   remaining.delete(key);
   return item;
  }),
 }));
 if(remaining.size)grouped.push({label:'Other documentation',rows:[...remaining.values()].sort((a,b)=>a.title.localeCompare(b.title))});
 return grouped.filter(group=>group.rows.length).map(({label,rows})=>
  '<div class="refreshCategory"><h3>'+esc(label)+'</h3><div class="refreshPageList">'+rows.map(render).join('')+'</div></div>').join('');
}

function failedCheckActions(scope,key,title,skipped){
 return '<div class="diagramReviewFooter"><div class="diagramActions" role="group" aria-label="'+esc('Failed check for '+title)+'" data-failed-check="'+scope+'">'+
  '<button type="button" data-retry-'+scope+'="'+esc(key)+'">Retry</button>'+
  '<button type="button" data-skip-check aria-pressed="'+skipped.has(key)+'">Skip</button></div></div>';
}

function refreshFollowupForm(key,review){
 const questions=review?.questions??[];
 return (review?.reason?'<p>'+esc(review.reason)+'</p>':'')+
  (questions.length?'<form data-refresh-decision="answer" data-refresh-key="'+esc(key)+'">'+
   questions.map(question=>'<label>'+esc(question)+'<textarea name="answer" maxlength="4000" required></textarea></label>').join('')+
   '<button type="submit">Submit answers and recheck</button></form>':'')+
  (review?'<form data-refresh-decision="verify" data-refresh-key="'+esc(key)+'">'+
   '<button type="submit">Confirm manually verified</button></form>':'');
}

function refreshReviewDecision(form){
 const key=form.dataset.refreshKey;
 return {decision:form.dataset.refreshDecision,key,keys:key?[key]:undefined,answers:new FormData(form).getAll('answer')};
}

function refreshReviewFlag(label,scope){
 return label?'<span class="refreshReviewFlag'+(label==='No pending updates'?' refreshReviewFlagClear':'')+'"><span aria-hidden="true">⚑</span> <span'+
  (['Refresh not requested','Check incomplete'].includes(label)?
   ' data-refresh-flag="'+scope+'" data-idle-label="'+esc(label)+'"':'')+'>'+esc(label)+'</span></span>':'';
}
function refreshChangeAction(name,key,title,options){
 return '<label class="refreshDocumentAction">Action for '+esc(title)+'<select name="'+name+
  '" form="documentationSyncForm" data-refresh-action="'+esc(key)+'" required>'+
  '<option value="">Choose an action</option>'+
  options.map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('')+
  '<option value="skip">Skip</option></select></label>';
}

function refreshCheckSummary(check,details=[]){
 if(!check)return '';
 const checked=Number.isInteger(check.checked)?check.checked+(check.checked===1?' page checked':' pages checked'):'Check complete';
 return '<span class="refreshCheckSummary">'+esc([checked,...details.filter(Boolean)].join(' · '))+'</span>';
}

function diagramFlags(value,attributes,label){
 return '<div class="diagramActions" role="group" aria-label="'+esc(label)+'" data-workflow-choice="'+esc(value??'')+'">'+
  [['accept','Accept'],['defer','Skip']].map(([choice,text])=>'<button type="button" aria-pressed="'+(choice===value)+
   '" data-diagram-decision="'+choice+'" '+attributes+'>'+text+'</button>').join('')+'</div>';
}

const workflowRetryNeeded=review=>review.state==='retry'||(['no_changes','published'].includes(review.state)&&
 review.findings.some(finding=>finding.kind==='no_evidence'));
const failedWorkflowCheck=review=>review.state==='failed'||workflowRetryNeeded(review)||
 (review.state==='published'&&review.findings.some(finding=>finding.kind==='failed'));
const diagramTypeLabels={flowchart:'Flowchart',sequenceDiagram:'Sequence diagram','stateDiagram-v2':'State diagram',
 erDiagram:'Entity relationship diagram',gantt:'Gantt chart'};
function diagramOutput(project,diagram,review){
 const params=new URLSearchParams({diagram:diagram.id});
 if(review){params.set('review',review.id);params.set('v',review.reviewHash);}
 const preview='/api/features/'+project.id+'/diagrampreview?'+params;
 const published=!review;
 const editable=project.diagramReady&&(!review||review.state==='review');
 return '<div class="diagramOutput"><details class="diagramSource" '+(published?'data-source-url="'+esc(preview+'&source=1')+'"':'')+'>'+
  '<summary><span>Show Mermaid code</span><span>Show diagram image</span></summary>'+
  '<form class="diagramSourceForm" data-diagram-source="'+esc(diagram.id)+'" '+
  (published?'data-published-document="'+esc(diagram.documentId)+'" ':'')+'>'+
  '<label>Mermaid source<textarea name="sourceCode" rows="9" maxlength="12000" spellcheck="false" '+
  (!editable||published?'readonly':'')+'>'+esc(diagram.code??'')+'</textarea></label>'+
  '<p role="status" class="diagramSourceStatus"></p>'+
  (editable?'<button type="submit" disabled>Save source and preview</button>':'')+'</form></details>'+
  '<a class="diagramPreview" href="'+esc(preview)+'" target="_blank" rel="noopener">'+
  '<img loading="lazy" src="'+esc(preview)+'" alt="'+esc('Diagram for '+diagram.sectionHeading)+'"></a></div>';
}
function diagramTypePicker(project,diagram,documentId){
 return '<form class="diagramEditForm" data-diagram-type="'+esc(diagram.id)+'" '+(documentId?'data-published-document="'+esc(documentId)+'"':'')+
  '><label>Diagram type<select name="type">'+
  Object.entries(diagramTypeLabels).filter(([value])=>value!=='gantt'||(project.diagramGantt&&diagram.ganttEligible)||value===diagram.type)
   .map(([value,label])=>'<option value="'+value+'" '+(value===diagram.type?'selected':'')+'>'+esc(label)+'</option>').join('')+
  '</select></label><label>Comment <textarea name="feedback" rows="2" maxlength="500" placeholder="What should change?"></textarea></label>'+
  '<button type="submit" disabled>Regenerate preview</button></form>';
}

function renderDiagramReviews(project,mount,runRefreshAction,groups,pages,skipped){
 const reviews=session?.login?project.diagramReviews??[]:[];
 const pending=reviews.filter(review=>['review','approved'].includes(review.state)&&review.candidates.length);
 const labels={review:'Awaiting review',approved:'Ready to publish',published:'Published',no_changes:'No updates found',
  failed:'Check failed',retry:'Retry needed',conflict:'Conflict'};
 const hasProblem=review=>failedWorkflowCheck(review)||review.state==='conflict'||
  review.findings.some(finding=>['failed','skipped','conflict','orphaned'].includes(finding.kind));
 const remember=(node,key)=>node.addEventListener('toggle',()=>{
  if(node.open)expandedDiagramReviews.add(key);else expandedDiagramReviews.delete(key);
 });
 const byDocument=new Map(reviews.map(review=>[review.documentId,review]));
 const rows=pages.map(page=>{
  const review=byDocument.get(page.documentId);
  byDocument.delete(page.documentId);
  return [page.key,{...page,review}];
 });
 for(const review of byDocument.values())rows.push([review.documentId,{title:review.title,documentId:review.documentId,review}]);
 const visibleRows=rows.filter(([,page])=>page.review?.state!=='no_changes'||page.review.findings.some(finding=>finding.kind!=='declined'));
 const markup=renderRefreshGroups(groups,visibleRows,({title,documentId,review})=>{
  if(!review)return refreshPageRow(title,!documentId?'Not published':project.diagramReady?'Not checked':'Checks unavailable');
  const actionable=['review','approved'].includes(review.state)&&review.candidates.length>0;
  const findings=review.findings.filter(finding=>finding.kind!=='declined');
  const problem=hasProblem(review);
  const failed=failedWorkflowCheck(review);
  const status=workflowRetryNeeded(review)?'Retry needed':failed?'Check failed':labels[review.state]??(problem?'Needs attention':review.state);
  const tone=problem?'attention':actionable?'action':review.state==='published'?'complete':'';
  if(!actionable&&!failed&&!findings.length)return refreshPageRow(title,status,tone);
  const items=(actionable?review.candidates:[]).map(diagram=>{
   const decision=review.decisions[diagram.id];
   const type=diagramTypeLabels[diagram.type];
   const evidence=[...new Set([...(diagram.grounding?.nodes??[]),...(diagram.grounding?.edges??[]),
    ...(diagram.provenance?.phases??[]).flatMap(phase=>[phase,...phase.tasks])].map(entry=>entry.evidence).filter(Boolean))];
   const controls=review.state==='review'?diagramFlags(decision,'data-diagram-id="'+esc(diagram.id)+'"',
    'Decision for '+diagram.sectionHeading):'';
   const typePicker=project.diagramReady&&review.state==='review'&&diagram.code?
    diagramTypePicker(project,diagram):'';
   const panelId=kind=>'diagram-'+kind+'-'+esc(diagram.id);
   const toggle=(kind,label)=>'<button type="button" aria-expanded="false" aria-controls="'+panelId(kind)+'" data-diagram-panel>'+label+'</button>';
   return '<li class="diagramCandidate"><header class="diagramCandidateHeading"><strong>'+esc(diagram.sectionHeading)+'</strong>'+
    '<span>'+esc(type??diagram.type)+(diagram.manual?' · Manually edited':'')+'</span></header>'+
    (diagram.code?diagramOutput(project,diagram,review):
     '<p class="diagramNote">Proposed removal of the existing diagram.</p>')+
    (diagram.provenance?'<p class="diagramNote">'+esc(diagram.provenance.estimate)+' estimated and '+esc(diagram.provenance.source)+
     ' sourced timings ('+Math.round(100*diagram.provenance.estimate/diagram.provenance.total)+'% estimated). Estimates cannot be verified against the source.'+
     (diagram.provenance.nominalAnchor?' Week labels use a nominal anchor.':'')+'</p>':'')+
    '<div class="diagramCardToolbar"><div class="diagramCardTools">'+(typePicker?toggle('edit','Edit diagram'):'')+
    (evidence.length?toggle('sources','Sources'):'')+'</div>'+
    (controls||'<span class="refreshPageStatus">'+(decision==='accept'?'Accepted':'Skipped')+'</span>')+'</div>'+
    (typePicker?'<div id="'+panelId('edit')+'" class="diagramCardPanel" hidden>'+typePicker+'</div>':'')+
    (evidence.length?'<div id="'+panelId('sources')+'" class="diagramCardPanel diagramEvidence" hidden>'+
     evidence.map(span=>'<blockquote>'+esc(span)+'</blockquote>').join('')+'</div>':'')+'</li>';
  }).join('');
  return '<details class="refreshPageDetails" data-diagram-document="'+esc(review.id)+'" data-workflow-page="'+esc(documentId)+'" '+
   (actionable?'data-workflow-hash="'+esc(review.reviewHash)+'" ':'')+(expandedDiagramReviews.has(documentId)?'open':'')+'>'+
   '<summary class="refreshPageRow"><span class="refreshPageTitle">'+esc(title)+'</span>'+refreshPageStatus(status,tone)+'</summary>'+
   '<div class="artifactDetails">'+(items?'<ul class="diagramCandidates">'+items+'</ul>':'')+
   (findings.length?'<ul class="diagramFindings">'+findings.map(f=>'<li>'+esc([f.section,f.reason].filter(Boolean).join(' · '))+'</li>').join('')+'</ul>':'')+
   (findings.some(f=>isModelLaneQuarantine({message:f.reason??''}))?modelLaneRecoveryButton:'')+
   (project.diagramReady&&failed?failedCheckActions('workflow',documentId,title,skipped):'')+
   (actionable&&review.state==='approved'?diagramFlags('', 'data-approved-workflow', 'Decision for '+title):'')+'</div></details>';
 });
 const panel=mount.querySelector('#workflowReviewList');
 panel.addEventListener('click',event=>{
  const button=event.target.closest('[data-diagram-panel]');
  if(!button)return;
  const card=button.closest('.diagramCandidate');
  const open=button.getAttribute('aria-expanded')==='false';
  for(const toggle of card.querySelectorAll('[data-diagram-panel]')){
   const expanded=toggle===button&&open;
   toggle.setAttribute('aria-expanded',String(expanded));
   el(toggle.getAttribute('aria-controls')).hidden=!expanded;
  }
 });
 const awaiting=pending.length;
 const checked=project.documentationRefreshChecks?.workflows;
 const needsAttention=reviews.some(hasProblem);
 const flag=!checked?'Refresh not requested':!awaiting&&needsAttention?'Check incomplete':!awaiting?
  (reviews.some(review=>review.state==='published')?'No pending updates':'No updates found'):'';
 panel.innerHTML='<details class="refreshReviewDisclosure" '+(awaiting||needsAttention?'open':'')+'><summary><span class="refreshReviewHeading">Workflow Approvals'+
  (needsAttention&&!Number.isInteger(checked?.checked)?'':refreshCheckSummary(checked))+'</span>'+
  refreshReviewFlag(flag,'workflows')+
  (awaiting?'<span class="artifactStatus">'+awaiting+' to review</span>':'')+'</summary><div class="refreshReviewContent">'+
  markup+'</div></details>';
 panel.querySelectorAll('[data-workflow-page]').forEach(node=>remember(node,node.dataset.workflowPage));
 panel.querySelectorAll('[data-diagram-decision]').forEach(button=>button.onclick=()=>{
  if(button.getAttribute('aria-pressed')==='true')return;
  const decision=button.dataset.diagramDecision;
  if(button.hasAttribute('data-approved-workflow')){
   setDiagramFlag(button.parentElement,decision);
   updateDocumentationActions(project);
   return;
  }
  return runRefreshAction('diagramdecision',{reviewId:button.closest('[data-diagram-document]').dataset.diagramDocument,
   diagramId:button.dataset.diagramId,decision},'Saving diagram decision.');
 });
}

function setDiagramFlag(group,decision){
 group.dataset.workflowChoice=decision;
 for(const button of group.querySelectorAll('[data-diagram-decision]'))
  button.setAttribute('aria-pressed',String(button.dataset.diagramDecision===decision));
}


let pendingUxFinding;
function mountUxDelivery(p,container){
 if(!globalThis.UxDelivery||(!p.content.uxDelivery&&p.content.documentation?.stageVersion!==2))return;
 const run=p.content.documentation??{},versions=run.artifacts?.['ux/package']??[],approved=run.approved?.['ux/package'];
 const section=document.createElement('section');container.prepend(section);
 const generatedHashes=new Set([run.penpotOutputs,run.penpotHistory].flatMap(revisions=>Object.values(revisions??{}).flatMap(views=>Object.values(views).flat(2).map(ref=>ref.bundleHash))));
 for(const v of Object.values(run.uxExecutionVersions??{}))generatedHashes.add(v.bundleHash);
 for(const v of run.designJob?.exports??[])generatedHashes.add(v.bundleHash);
 const referenceInputs=Object.values(p.content.uxDelivery?.bundles??{}).filter(b=>!generatedHashes.has(b.bundleHash)).sort((a,b)=>Number(a.approved)-Number(b.approved));
 const uxReferences=revision=>(run.uxBundleVersions?.[revision]??(revision===versions.length?Object.values(p.content.uxDelivery?.bundles??{}).filter(b=>!b.manifest.scope.storyIds.length&&!generatedHashes.has(b.bundleHash)).map(b=>b.bundleHash):[])).flatMap(hash=>{const bundle=p.content.uxDelivery?.bundles?.[hash];return bundle?bundle.manifest.files.filter(f=>f.mediaType.startsWith('image/')).map(f=>({...f,bundleHash:hash})):[];});
 const uxIndex=documentationStages.findIndex(stage=>stage.prefix==='ux');
 const active=run.stage===uxIndex,reviewing=active&&run.status==='in_review';
 const generate=container.querySelector('#generate');
 const blocked=p.dashboardProgress?.runnable===false;
 const failed=run.failures?.['ux/package'];
 const item=container.querySelector('[data-artifact-page="ux/package"]');
 const needsDraft=active&&run.status==='generating';
 if(item&&((blocked&&needsDraft)||run.failures?.['ux/package']))item.open=true;
 if(item&&versions.length){
  const summary=item.querySelector('summary>span');
  if(summary)summary.textContent='Written specification and change requests';
 }
 if(generate&&needsDraft&&!generate.disabled&&!failed)generate.hidden=true;
 const openTab=prefix=>el('documentationTab'+documentationStages.findIndex(stage=>stage.prefix===prefix))?.click();
 const job=run.designJob;
 const running=job?.state==='queued';
 const advisory=job?.state==='needs_changes'&&job.key===p.penpotDesign?.key;
 const resumable=(advisory||['failed','stopped'].includes(job?.state))&&(!job.key||job.key===p.penpotDesign?.key);
 const schedule=options=>action('uxdeliverydesign',options,'Scheduling design generation.');
 function createViews(){return schedule({key:p.penpotDesign.key});}
 const resumeFinding=pendingUxFinding?.key===p.penpotDesign?.key?pendingUxFinding?.index:undefined;
 pendingUxFinding=undefined;
 globalThis.UxDelivery.mount(section,{
  resumeFinding,
  design:p.penpotDesign,coverage:p.penpotDesign?.coverage??run.uxCoverage?.[p.penpotDesign?.key],active,pastUx:['technical','pm'].includes(documentationStages[run.stage]?.prefix)||run.status==='approved',
  functionalExport:run.stage===1&&run.status==='exporting',
  exporting:active&&run.status==='exporting',busy:Boolean(p.dashboardOperation),
  locked:Boolean(approved||Object.keys(run.artifacts??{}).some(key=>key.startsWith('technical/'))),
  needsDraft,canApprove:reviewing&&!p.dashboardOperation,
  blocker:needsDraft&&(failed||blocked)?(failed?'Open the failed page below, check the error and retry drafting.':
   'Check the pending pages below for missing prerequisites or unanswered questions.'):undefined,
  referenceInputs,metadata:p.content.uxDelivery??run.uxDelivery,current:versions.length?{...versions.at(-1),revision:versions.length,references:uxReferences(versions.length)}:undefined,previous:approved?{...versions[approved-1],revision:approved,references:uxReferences(approved)}:undefined},{
  showArtifacts:visible=>section.classList.toggle('ux-setup-only',!visible),
  connectDesign:()=>openSetup(),
  running,
  interrupted:resumable,
  prototypeJob:job?.prototype?job:null,
  generatePrototype:active&&!running&&!resumable&&!p.dashboardOperation?feedback=>schedule({prototype:p.penpotDesign.prototype.revision,feedback}):undefined,
  prototypeHistory:active&&!running?(version,operation,expected)=>action('uxdeliverydesign',{prototypeHistory:{version,operation,expected}},'Updating prototype history.'):undefined,
  preview:(version,input)=>api('features/'+p.id+'/prototypepreview',{version,input}),
  designPackage:reviewing&&!running&&!resumable&&!approved&&!p.dashboardOperation?createViews:undefined,
  design:reviewing&&!running&&(!resumable||advisory)&&!approved&&!p.dashboardOperation?(kind,revision)=>action('uxdeliverydesign',{key:p.penpotDesign.key,kind,...revision},'Preparing the design and saving its preview.'):undefined,
  dismissFinding:reviewing&&!running&&!approved&&!p.dashboardOperation?(id,index)=>{
   pendingUxFinding={key:p.penpotDesign.key,index};
   return action('uxdeliverydesign',{dismissFinding:id},'Dismissing visual feedback.');
  }:undefined,
  openTechnical:()=>openTab('technical'),openFunctional:()=>openTab('functional'),
  generate:!running&&!resumable&&generate&&!generate.disabled?()=>generate.click():undefined,
  publish:()=>el('refreshDocumentation')?.click(),
  approve:()=>action('gate',{gate:'G'+(run.stage+1),decision:'approve'},'Approving UX documentation.'),
  renderMarkdown:(el,text)=>{el.innerHTML=markdown(text);},resolveReference:ref=>'./design/'+encodeURIComponent(ref.bundleHash??'')+'-'+encodeURIComponent(ref.path)});
 if(active&&(running||resumable)){
  const progress=document.createElement('div'),control=document.createElement('button');
  const label=job.key?job.remaining[0]||'Finishing':'UX brief';
  progress.setAttribute('role','status');
  const count=job.remaining.length;
  progress.textContent=(running?(job.attempt?'Retry scheduled':'Generating'):job.state==='failed'?'Needs attention':'Stopped')+' · '+label+' · '+count+(count===1?' view remaining':' views remaining');
  const actions=section.querySelector('.foundationSetupActions');
  if(resumable){
   control.type='button';
   control.textContent='Resume';
   control.className='uxGenerationControl uxResumeGeneration';
   control.setAttribute('data-ux-generate','');
   control.onclick=()=>schedule({resume:job.id});
   actions.prepend(control);
  }
  if(!advisory)actions.previousElementSibling.append(progress);
  if(running){
   const poll=async()=>{
    if(!section.isConnected||current?.id!==p.id)return;
    try{
     if(!busy){
      const latest=await api('features/'+p.id);
      if(!busy&&section.isConnected&&current===p&&latest.version!==p.version){
       current=latest;await route();return;
      }
     }
    }catch{progress.title='Unable to refresh progress. Retrying shortly.';}
    finally{if(section.isConnected)setTimeout(poll,4000);}
   };
   setTimeout(poll,4000);
  }
 }
 section.addEventListener('ux-delivery:decisions',e=>action('uxdeliverydecisions',e.detail,'Saving UX choices.'));
 const references=section.querySelector('.ux-references');
 const form=document.createElement('form');form.innerHTML='<label>Reference files<input name="files" type="file" multiple required></label><small>Up to 4 MiB per file</small><label>Design notes (optional)<textarea name="notes" maxlength="8000" placeholder="What should the design follow?"></textarea></label><p role="alert"></p><button class="primary">Import references</button>';
  form.onsubmit=async e=>{e.preventDefault();try{const files=[];for(const file of form.elements.files.files){if(file.size>4*1024*1024)throw Error('Each reference must be 4 MiB or smaller.');const bytes=new Uint8Array(await file.arrayBuffer());let raw='';for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));files.push({path:file.name,base64:btoa(raw)});}await action('uxdeliveryimport',{notes:form.elements.notes.value,files},'Importing design references.');if(current?.id===p.id)document.querySelector('#documentationStagePanel .ux-references:not([open])')?.showModal();
 }catch(error){form.querySelector('[role=alert]').textContent=error.message;}};
 references.append(form);
 const setup=document.createElement('dialog');
 setup.className='penpotSetup';
 setup.setAttribute('aria-labelledby','penpotHeading');
 setup.innerHTML=`<header><h2 id="penpotHeading">Connect Penpot</h2><button type="button" data-close>Close</button></header>
 <ol aria-label="Connection progress"><li>1. Service</li><li>2. Select page</li><li>3. Confirm</li></ol>
 <form data-penpot-config data-tool-setup>
 <section><h3></h3><p></p>
 <div data-help hidden><p>Ask the Workspace operator to check the design services, then retry.</p>

 <a href="https://help.penpot.app/mcp/" target="_blank" rel="noopener">Penpot setup guide ↗</a></div>
 <label>Connection<select name="server"><option value="local">This computer</option><option value="workspace">Workspace server</option></select></label></section>
 <section hidden><h3></h3><p></p>
 <a data-editor href="https://service.invalid/" target="_blank" rel="noopener noreferrer">Open Penpot</a><details><summary>First time using the plugin?</summary><p>In Penpot, open the Plugins menu and install the plugin from this address. Run it and choose Connect to MCP server.</p><code>https://service.invalid/manifest.json</code></details>
 <label>Connection code<input name="sessionId" autocomplete="off" placeholder="Paste the code from Penpot"></label></section>
 <section hidden><h3>Check the destination</h3><dl><dt>File</dt><dd></dd><dt>Page</dt><dd></dd></dl><p></p></section>
 <p role="alert"></p><footer><button type="button" data-back>Back</button><button class="primary" type="submit">Find page</button></footer></form>`;
 section.append(setup);
 const configForm=setup.querySelector('form'),server=configForm.elements.server,code=configForm.elements.sessionId;
 const stages=setup.querySelectorAll('section'),next=configForm.querySelector('[type=submit]'),back=configForm.querySelector('[data-back]'),message=configForm.querySelector('[role=alert]');
 let step=0,readOnly=false,target,sequence=0;
 server.value=p.penpotDesign?.installed&&!p.content.settings?.penpot?.localMcp?'workspace':'local';
 server.parentElement.hidden=!p.penpotDesign?.installed;
 function displayStep(index){
  step=index;message.textContent='';
  stages.forEach((s,i)=>s.hidden=i!==index);
  setup.querySelectorAll('li').forEach((li,i)=>li.setAttribute('aria-current',i===index?'step':'false'));
  next.textContent=['Check again','Find page',readOnly?'Use this file':'Connect this page'][index];
  back.hidden=index===0;next.disabled=false;
  if(index===1){
   stages[1].querySelector('h3').textContent=readOnly?'Open your reference file':'Open an empty page in Penpot';
   stages[1].querySelector('p').textContent=server.value==='local'?'Open the Penpot MCP plugin on that page. Select Connect MCP Server, then Copy. Paste the code below.':'In the Penpot toolbar, open MCP and choose Copy session ID.';
   stages[1].querySelector('[data-editor]').hidden=stages[1].querySelector('details').hidden=server.value!=='local';
   code.focus();
  }
 }
 async function advance(){
  const request=++sequence,localMcp=server.value==='local',sessionId=code.value.trim();
  if(step===1&&!sessionId){message.textContent='Paste the session ID from Penpot.';code.focus();return;}
  next.disabled=true;message.textContent='';
  const endpoint='features/'+p.id+'/uxdeliverypenpot';
  try{
   if(step===2){
    next.textContent='Connecting…';
    await api(endpoint+'config',{version:p.version,fileId:target.fileId,pageId:readOnly?'':target.pageId,sessionId,localMcp});
    setup.close();if(current?.id===p.id)await route();return;
   }
   if(!step){
    stages[0].querySelector('h3').textContent='Checking the Penpot service…';
    stages[0].querySelector('p').textContent='';
    stages[0].querySelector('[data-help]').hidden=true;
   }
   next.textContent=step?'Finding page…':'Checking…';
   const result=await api(endpoint+'inspect',{localMcp,readOnly,sessionId:step?sessionId:''});
   if(request!==sequence)return;
   if(result.state==='online'){displayStep(1);return;}
   if(result.state==='ready'){
    target=result;displayStep(2);
    const fields=setup.querySelectorAll('dd');fields[0].textContent=result.file;fields[1].textContent=result.page;
    stages[2].querySelector('p').textContent=readOnly?'Auto-PM will only read the selected file.':'Keep this page open. Auto-PM will add boards here when you choose a design to create.';
    return;
   }
   if(result.state==='offline'||result.state==='unsupported'){
    displayStep(0);
    stages[0].querySelector('h3').textContent=result.state==='offline'?'Penpot service unavailable':'Update the Penpot service';
    stages[0].querySelector('p').textContent=localMcp?'Start the local Penpot service, then select Check again.':'Check that the Workspace Penpot service is running and supports connected tabs.';
    stages[0].querySelector('[data-help]').hidden=!localMcp;
    return;
   }
   displayStep(1);message.textContent=result.state==='occupied'?'This page is already in use. Open a new empty page and try again.':'No connected tab matched that code. Reconnect the plugin and copy the new session ID.';
  }catch(error){
   if(request!==sequence)return;
   displayStep(step);message.textContent=error.message;
   if(!step)stages[0].querySelector('h3').textContent='Could not check the connection';
  }
 }
 function openSetup(referenceOnly=false){
  readOnly=referenceOnly;code.value='';target=null;
  setup.querySelector('h2').textContent=readOnly?'Connect a reference file':'Connect Penpot';
  displayStep(0);setup.showModal();advance();
 }
 setup.querySelector('[data-close]').onclick=()=>setup.close();
 setup.onclose=()=>{sequence++;};
 server.onchange=advance;
 back.onclick=()=>{sequence++;displayStep(step-1);if(!step)advance();};
 configForm.onsubmit=e=>{e.preventDefault();advance();};
 const penpot=document.createElement('section');
 penpot.innerHTML='<h3>Import a Penpot screen</h3><p>Use an existing Penpot design as a reference.</p>';
 if(!p.content.settings?.penpot?.fileId){
  const link=document.createElement('button');link.textContent='Connect a reference file';link.onclick=()=>{references.close();openSetup(true);};penpot.append(link);
 }else{
  penpot.insertAdjacentHTML('beforeend','<form data-penpot-export><label>Page ID<input name="pageId" required></label><label>Shape ID<input name="shapeId" required></label><button>Import selected screen</button></form>');
  penpot.querySelector('form').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;action('uxdeliverypenpot',{pageId:f.elements.pageId.value,shapeId:f.elements.shapeId.value},'Exporting selected Penpot screen.');};
 }
 references.append(penpot);
 const storybook=document.createElement('details');storybook.innerHTML='<summary>Use Storybook component references</summary><form><label>Component IDs (one per line)<textarea name="componentIds" required></textarea></label><label>Composed source ID (optional)<input name="storybookId"></label><button>Snapshot component documentation</button></form><p>Requires a configured Storybook 11 docs MCP endpoint. Import screen images separately when visual references are needed.</p>';
 storybook.querySelector('form').onsubmit=e=>{e.preventDefault();const f=e.currentTarget;action('uxdeliverystorybook',{componentIds:f.elements.componentIds.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean),storybookId:f.elements.storybookId.value||undefined},'Reading selected Storybook component references.');};references.append(storybook);
 const source=document.createElement('label');
 source.innerHTML='Reference source<select><option>Upload files</option><option>Penpot</option><option>Storybook</option></select>';
 if(p.penpotDesign?.managed){
  penpot.remove();storybook.remove();
 }else form.before(source);
 const select=source.querySelector('select');
 select.onchange=()=>[form,penpot,storybook].forEach((panel,index)=>{
  panel.hidden=index!==select.selectedIndex;
  if(index)panel.open=!panel.hidden;
 });
 select.onchange();
 if(referenceInputs.length){
  const head=references.querySelector('header');
  const review=document.createElement('div');review.className='referenceReview';
  const picker=document.createElement('select');picker.setAttribute('aria-label','Review reference');
  const row=document.createElement('div');row.className='referencePreview';
  const approve=document.createElement('button');approve.type='button';approve.className='primary';approve.textContent='Approve these references';
  head.append(review);review.append(picker,approve);head.after(row);
  referenceInputs.forEach((b,i)=>{
   const files=b.manifest.files;
   picker.add(new Option((b.approved?'Approved':'Review')+' - '+(files[0]?.path||'Notes')+(files.length>1?' +'+(files.length-1):'')+' ('+(i+1)+'/'+referenceInputs.length+')',i));
  });
  picker.onchange=()=>{
   const bundle=referenceInputs[picker.selectedIndex];
   approve.hidden=!!bundle.approved;
   approve.onclick=()=>action('uxdeliveryapprove',{bundleHash:bundle.bundleHash},'Approving exact design references.');
   row.replaceChildren();
   const caption=document.createElement('p');
   caption.textContent=[bundle.manifest.scope.storyIds.length?'Stories '+bundle.manifest.scope.storyIds.join(', '):'Feature reference',bundle.manifest.notes].filter(Boolean).join(' - ');
   row.append(caption);
  for(const file of bundle.manifest.files){const url='./design/'+encodeURIComponent(bundle.bundleHash)+'-'+encodeURIComponent(file.path);if(['image/png','image/jpeg','image/webp'].includes(file.mediaType)){const image=document.createElement('img');image.loading='lazy';image.src=url;image.alt=file.path;row.append(image);}else{const link=document.createElement('a');link.href=url;link.textContent=file.path;row.append(link);}}
  };
  picker.onchange();
 }

}

function renderDocumentation(p,b){
 const r=p.content.documentation;
 const hasPublishedPage=hasPublishedDocumentation(p);
 const resumePublishing=r.status==='exporting';
 const canRefresh=hasPublishedPage&&!resumePublishing;
 const canApprovePublication=r.status==='in_review'&&r.stage===3;
 const groups=documentationPageGroups(p);
 const savedTab=documentationTab.get(p.id);
 const refreshReviews=r.refreshReviews||{};
 const pendingRefresh=Object.keys(r.stale||{}).filter(key=>key!=='validation/report'&&
  (key.startsWith('manual:')?r.manualPages?.[key.slice(7)]?.id:r.approved[key]));
 const candidates=new Map((p.documentationSyncCandidates??[]).filter(candidate=>{
  if(candidate.key){
   if(candidate.modelSuggested!==undefined)return candidate.modelSuggested;
   const approved=r.approved[candidate.key];
   return r.artifacts[candidate.key]?.slice(r.publishedVersions?.[candidate.key]??approved-1,approved)
    .some(version=>version.origin==='merge');
  }
  const page=r.manualPages?.[candidate.requestId];
  if(page?.refreshSuggested)return true;
  const key='manual:'+candidate.requestId;
  const latest=(p.events??[]).find(event=>
   (event.action==='Published documentation page'&&event.detail?.id===candidate.documentId)||
   (event.action==='Checked documentation impact'&&event.detail?.updated?.includes(key)));
  return latest?.action==='Checked documentation impact';
 }).map(page=>[page.key??'manual:'+page.requestId,page]));
 const documentGroups=groups.map(({label,keys,manualPages})=>({label,keys:[...keys,...manualPages.map(([id])=>'manual:'+id)]}));
 const pages=documentationReviewPages(r,groups);
 const knownKeys=new Set(pages.map(page=>page.key));
 const documentRows=pages.map(page=>[page.key,page]);
 for(const [key,candidate] of candidates){
  if(!knownKeys.has(key))documentRows.push([key,{key,title:candidate.title,approved:true}]);
 }
 const checked=p.documentationRefreshChecks?.documents;
 const unchanged=new Set(checked?.unchanged??[]);
 const previouslyUpdated=new Set(checked?.updated??[]);
 const legacyFailures=new Map((checked?.failed??[]).map(({key,error})=>[key,error]));
 const failures=new Set(pendingRefresh.filter(key=>refreshReviews[key]?.failed===true||
  (refreshReviews[key]?.status==='verify'&&legacyFailures.has(key)&&legacyFailures.get(key)===refreshReviews[key].reason)));
 const skipped=skippedRefreshChecks.get(p.id)??{document:new Set(),workflow:new Set()};
 const failedWorkflowIds=new Set((p.diagramReviews??[]).filter(failedWorkflowCheck).map(review=>review.documentId));
 for(const key of skipped.document)if(!failures.has(key))skipped.document.delete(key);
 for(const id of skipped.workflow)if(!failedWorkflowIds.has(id))skipped.workflow.delete(id);
 skippedRefreshChecks.set(p.id,skipped);
 const findings=Boolean(checked?.updated?.length||checked?.review?.length||checked?.failed?.length);
 const noUpdates=!findings&&!candidates.size&&pendingRefresh.every(key=>refreshReviews[key]?.status==='no_impact');
 const needsClarification=pendingRefresh.filter(key=>refreshReviews[key]?.status==='questions').length;
 const needsVerification=pendingRefresh.filter(key=>refreshReviews[key]?.status==='verify').length;
 const hasFailedCheck=pendingRefresh.some(key=>failures.has(key));
 const visibleDocumentRows=documentRows.filter(([key])=>candidates.has(key)||
  (pendingRefresh.includes(key)?failures.has(key)||refreshReviews[key]?.status!=='no_impact':!unchanged.has(key)&&!previouslyUpdated.has(key)));
 const documentFlag=!checked?'Refresh not requested':!candidates.size&&(needsClarification||needsVerification)?
  'Follow-up needed':noUpdates?'No updates found':!candidates.size?'No pending updates':'';
 const researchTab=-1;
 const stageOrder=r.stageVersion===2?[0,1,4,2,3]:[0,1,2,3];
 const sections=[{label:'Research',index:researchTab},...stageOrder.map(index=>({label:documentationStages[index].label,index}))];
 const linkedStage=documentationStages.findIndex(stage=>stage.prefix===location.hash.slice(1).split('/')[3]);
 const selected=location.hash.endsWith('/documentation/research')?researchTab:stageOrder.includes(linkedStage)?linkedStage:savedTab?.stage===r.stage?savedTab.selected:r.stage;
 b.innerHTML='<div class="documentationToolbar"><div class="subtabs documentationTabs" role="tablist" aria-label="Documentation sections">'+
  sections.map(({label,index})=>'<button type="button" role="tab" id="documentationTab'+index+
   '" aria-controls="documentationStagePanel" aria-selected="'+(selected===index)+'" tabindex="'+(selected===index?0:-1)+
   '" data-documentation-tab="'+index+'" class="'+(index===researchTab?'researchTab ':'')+(selected===index?'active':'')+'">'+esc(label)+'</button>').join('')+
  '</div><div class="artifactActions"><button type="button" class="primary" id="refreshDocumentation"'+
  (canRefresh?' aria-haspopup="dialog"':'')+'>'+
  (resumePublishing?'Resume Publishing':canRefresh?'Refresh Documentation':'Publish Documentation')+'</button></div></div>'+
  '<dialog id="refreshScopeDrawer" class="wpDrawer documentationPagePanel refreshScopeDrawer" aria-labelledby="refreshScopeTitle">'+
  '<header class="refreshScopeHeader"><h2 id="refreshScopeTitle">Refresh Documentation</h2>'+
  '<div class="refreshHeaderActions"><button type="submit" form="documentationSyncForm" class="primary" id="syncDocumentation" aria-describedby="processChangesHint" disabled>Process Changes</button>'+
  '<form method="dialog"><button aria-label="Close refresh panel">Close</button></form></div></header>'+
  '<div class="refreshScopeContent"><form id="refreshScopeForm" class="refreshScopeForm">'+
  '<fieldset><legend>Refresh scope</legend><div class="refreshChoices">'+
  '<label class="refreshChoice"><input class="check" type="checkbox" name="documents" checked><span><strong>Documents</strong>'+
  '<small>Check pages marked for refresh.</small></span></label>'+
  '<label class="refreshChoice"><input class="check" type="checkbox" name="workflows" '+(p.diagramReady?'checked':'disabled')+'><span><strong>Workflow diagrams</strong>'+
  '<small>'+(p.diagramReady?'Check published pages for diagram updates.':
   (p.content.settings?.diagramChecks===false?'Workflow checks are off in Project Settings.':'Available after documentation is published to Outline.'))+'</small></span></label></div></fieldset>'+
  '<div class="refreshScopeActions"><label>Diagram focus<select name="diagramFocus" '+(p.diagramReady?'':'disabled')+'>'+
  '<option value="auto">Automatic</option><option value="data-flow">Data flow</option>'+
  '<option value="system-interactions">System interactions</option></select></label>'+
  '<select name="documentPages" aria-label="Document pages">'+
  '<option value="all">Check marked pages</option><option value="retry">Retry failed pages only</option></select>'+
  '<button type="submit" id="prepareDocumentation">'+
  '<span>Check and prepare updates</span><span hidden>'+progressIcon+'Preparing Updates</span></button></div>'+
  '<div id="prepareDocumentationProgress" class="refreshPreparationProgress" hidden>'+
  '<span id="prepareDocumentationProgressText" role="status"></span><progress aria-label="Pages checked"></progress></div></form>'+
  '<p id="refreshOperationStatus" role="status" hidden></p><p id="refreshScopeStatus" role="status" hidden></p>'+
  '<details class="refreshReviewDisclosure refreshResults" '+(candidates.size||hasFailedCheck?'open':'')+'><summary><span class="refreshReviewHeading">Document review'+
  refreshCheckSummary(checked,[needsClarification?needsClarification+' need clarification':'',
   needsVerification?needsVerification+' need verification':''])+'</span>'+
  (candidates.size?'<span class="artifactStatus">'+candidates.size+' to review</span>':'')+
  refreshReviewFlag(documentFlag,'documents')+'</summary><div class="refreshReviewContent">'+
  (pendingRefresh.some(key=>refreshReviews[key]?.status==='no_impact')?
   '<form data-refresh-decision="confirm_no_impact"><button type="submit">Confirm all no-impact findings</button></form>':'')+
  renderRefreshGroups(documentGroups,visibleDocumentRows,({key,title,approved})=>{
   const candidate=candidates.get(key);
   const stale=pendingRefresh.includes(key);
   const review=refreshReviews[key];
   const failed=stale&&failures.has(key);
   const status=failed?'Check failed':({no_impact:'No impact found',questions:'Clarification needed',verify:'Needs verification'}[review?.status]??
    (stale?'Marked for refresh':candidate?(candidate.canPublish===false?'Update prepared':'Ready to publish'):
     !approved?'Awaiting approval':'Not checked'));
   const tone=failed||['questions','verify'].includes(review?.status)?'attention':
    review?.status==='no_impact'?'complete':candidate&&!stale?'action':'';
   if(!candidate&&!stale)return refreshPageRow(title,status,tone);
   const showBody=body=>key.endsWith('.json')?'<pre>'+esc(body)+'</pre>':markdown(body);
   return '<details class="refreshPageDetails" data-refresh-page="'+esc(key)+'"><summary class="refreshPageRow"><span class="refreshPageTitle">'+esc(title)+'</span>'+
    refreshPageStatus(status,tone)+'</summary><div class="artifactDetails">'+
    (stale?refreshFollowupForm(key,review??{}):'')+
    (failed?failedCheckActions('document',key,title,skipped.document):'')+
    (candidate?'<details><summary>Review updated content</summary><div class="artifactDocument">'+
    showBody(candidate.body)+'</div></details>'+
    (candidate.previousBody!==undefined?'<details><summary>'+ (candidate.documentId?'Review previously published content':'Review previous version')+'</summary><div class="artifactDocument">'+
     showBody(candidate.previousBody)+'</div></details>':'')+
    refreshChangeAction('documentAction',key,title,[
     ...(!stale&&candidate.canPublish!==false?[['publish','Publish to Outline']]:[]),
     ['refresh','Mark for refresh'],
    ]):'')+
    '</div></details>';
  })+'</div></details>'+
  '<div id="workflowReviewList"></div>'+
  '<form id="documentationSyncForm"></form>'+
  '<p id="processChangesHint" hidden>Choose an action for every change, including any you want to skip.</p>'+
  '</div></dialog>'+
  '<div id="documentationStagePanel" role="tabpanel" aria-labelledby="documentationTab'+selected+
  '" tabindex="0"></div>';
 const drawer=el('refreshScopeDrawer');
 const stagePanel=el('documentationStagePanel');
 const refreshForm=el('refreshScopeForm');
 const syncForm=el('documentationSyncForm');
 const actionKey=control=>control.name+':'+control.dataset.refreshAction;
 const activeWorkflowReviews=new Map((p.diagramReviews??[]).filter(review=>['review','approved'].includes(review.state))
  .map(review=>[review.documentId,review]));
 const pageDiagramPickers=documentId=>{
  if(!session?.login||!p.diagramReady||!documentId)return '';
  const review=activeWorkflowReviews.get(documentId);
  const diagrams=review?review.candidates.filter(diagram=>diagram.code):
   (p.publishedDiagrams??[]).filter(diagram=>diagram.documentId===documentId);
  const pickers=diagrams.map(diagram=>'<details class="diagramEdit"><summary>Edit diagram · '+esc(diagram.sectionHeading)+'</summary>'+
   diagramOutput(p,diagram,review)+(review?.state==='approved'?'':diagramTypePicker(p,diagram,review?undefined:documentId))+'</details>').join('');
  return review&&pickers?'<div data-diagram-document="'+esc(review.id)+'" data-workflow-hash="'+esc(review.reviewHash)+
   '" data-workflow-page="'+esc(documentId)+'">'+pickers+'</div>':pickers;
 };
 for(const panel of [drawer,stagePanel]){
  panel.addEventListener('toggle',async event=>{
   const details=event.target;
   if(!details.matches('details[data-source-url]')||!details.open||details.dataset.loading)return;
   details.dataset.loading='true';
   const form=details.querySelector('form');
   const status=form.querySelector('[role="status"]');
   status.textContent='Loading published Mermaid source…';
   try{
    const {code,sourceHash}=await api(details.dataset.sourceUrl.replace('/api/',''));
    form.dataset.sourceHash=sourceHash;
    const source=form.elements.sourceCode;
    source.defaultValue=code;
    source.value=code;
    source.readOnly=false;
    details.removeAttribute('data-source-url');
    status.textContent='';
   }catch(error){
    status.textContent=error.message;
   }finally{
    delete details.dataset.loading;
   }
  },true);
  function updateDiagramForm(event){
   const form=event.target.closest('form[data-diagram-type]');
   if(!form)return;
   const {type,feedback}=form.elements;
   form.querySelector('button').disabled=type.value===type.querySelector('option[selected]').value&&!feedback.value.trim();
  }
  panel.addEventListener('change',updateDiagramForm);
  panel.addEventListener('input',updateDiagramForm);
  panel.addEventListener('input',event=>{
   const form=event.target.closest('form[data-diagram-source]');
   const button=form?.querySelector('button');
   if(button)button.disabled=!event.target.value.trim()||event.target.value===event.target.defaultValue;
  });
  panel.addEventListener('submit',event=>{
   const form=event.target.closest('form[data-diagram-type],form[data-diagram-source]');
   if(!form)return;
   event.preventDefault();
   if(form.querySelector('button')?.disabled!==false||busy||dashboardUpdate?.operation)return;
   const review=form.closest('[data-diagram-document]');
   const documentId=form.dataset.publishedDocument;
   expandedDiagramReviews.add(documentId??review.dataset.workflowPage);
   const manual=Boolean(form.dataset.diagramSource);
   if(!manual&&!drawer.open)drawer.showModal();
   return runRefreshAction('diagramtype',{documentId,reviewId:review?.dataset.diagramDocument,
    reviewHash:review?.dataset.workflowHash,diagramId:form.dataset.diagramSource??form.dataset.diagramType,
    ...(manual?{sourceCode:form.elements.sourceCode.value,sourceHash:form.dataset.sourceHash}:
     {type:form.elements.type.value,feedback:form.elements.feedback.value.trim()})},
   manual?'Saving Mermaid source…':'Regenerating diagram preview…',manual?form.querySelector('[role="status"]'):undefined);
  });
 }
 drawer.onchange=()=>updateDocumentationActions(p);
 drawer.oncancel=event=>{if(busy)event.preventDefault();};
 drawer.querySelector('form[method="dialog"]').onsubmit=event=>{if(busy)event.preventDefault();};
 on('refreshDocumentation',()=>{
  if(resumePublishing)return action('export',{},'Resuming publishing');
  if(canRefresh)return drawer.showModal();
  if(canApprovePublication)return action('gate',{gate:'G'+(r.stage+1),decision:'approve',
   waivers:(r.validation||[]).map(issue=>({finding:issue.text,actor:session.login||'local operator',
    rationale:el('waiver')?.value||''}))},'Publishing documentation to Outline.');
 });
 async function runRefreshAction(actionName,selection,label,sourceStatus){
  if(busy||dashboardUpdate?.operation)return;
  const restore=new Map([...drawer.querySelectorAll('[data-refresh-action]')].map(control=>[actionKey(control),control.value]));
  const approvedChoices=new Map([...drawer.querySelectorAll('[data-approved-workflow][aria-pressed="true"]')].map(button=>
   [button.closest('[data-diagram-document]').dataset.workflowHash,button.dataset.diagramDecision]));
  const scope={documents:refreshForm.elements.documents.checked,workflows:refreshForm.elements.workflows.checked,
   documentPages:refreshForm.elements.documentPages.value,diagramFocus:refreshForm.elements.diagramFocus.value};
  const expanded=[...drawer.querySelectorAll('[data-refresh-page][open]')].map(node=>node.dataset.refreshPage);
  const scrollTop=drawer.scrollTop;
  const status=sourceStatus??el('refreshScopeStatus');
  const preparing=actionName==='refreshdocumentation';
  drawer.toggleAttribute('data-preparing',preparing);
  drawer.toggleAttribute('data-processing',actionName==='syncdocumentation');
  if(preparing){
   drawer.toggleAttribute('data-preparing-documents',selection.documents);
   drawer.toggleAttribute('data-preparing-workflows',selection.workflows);
  }
  status.hidden=preparing;
  status.textContent=preparing?'':label;
  busy=true;
  updateDocumentationActions(p);
  try{
   let result,checkError;
   try{
    const response=await api('features/'+p.id+'/'+actionName,{version:p.version,n8nRequestId:crypto.randomUUID(),...selection});
    result=await resolveN8nResult(p.id,response,n8nProgress(status,label));
   }catch(error){
    if(!preparing)throw error;
    checkError=error;
    recordDocumentationFailure(p,label,error);
   }
   if(!drawer.isConnected||current?.id!==p.id||screen!=='Documentation')return;
   await route();
   const panel=el('refreshScopeDrawer');
   if(!panel||current?.id!==p.id)return;
   const nextForm=el('refreshScopeForm');
   nextForm.elements.documents.checked=scope.documents;
   nextForm.elements.workflows.checked=scope.workflows&&!nextForm.elements.workflows.disabled;
   nextForm.elements.documentPages.value=scope.documentPages;
   nextForm.elements.diagramFocus.value=scope.diagramFocus;
   updateDocumentationActions();
   for(const control of panel.querySelectorAll('[data-refresh-action]')){
    const value=restore.get(actionKey(control));
    if(control.name==='documentAction'&&value==='refresh'&&result?.markedForRefresh?.includes(control.dataset.refreshAction))continue;
    if([...control.options].some(option=>option.value===value))control.value=value;
   }
   for(const node of panel.querySelectorAll('[data-refresh-page]'))node.open=expanded.includes(node.dataset.refreshPage);
   for(const button of panel.querySelectorAll('[data-approved-workflow]')){
    const choice=approvedChoices.get(button.closest('[data-diagram-document]').dataset.workflowHash);
    if(choice===button.dataset.diagramDecision)setDiagramFlag(button.parentElement,choice);
   }
   const nextStatus=el('refreshScopeStatus');
   nextStatus.hidden=false;
   nextStatus.textContent=actionName==='syncdocumentation'?
    [result.published.length+' published',result.unchanged.length+' already current',result.markedForRefresh.length+' marked for refresh',
     ...result.failed.map(({title,error})=>title+' could not be published. '+error)].join(' · '):
    preparing?(checkError?.message??'Check complete. Review the results below.'):
    actionName==='diagramtype'?(selection.sourceCode===undefined?'Preview regenerated. Review the new diagram.':
     'Mermaid source saved. Review the updated diagram.'): 'Review updated.';
   panel.showModal();
   if(actionName==='diagramdecision'){
    panel.scrollTop=scrollTop;
    const selected=[...panel.querySelectorAll('[data-diagram-id]')].find(button=>
     button.closest('[data-diagram-document]').dataset.diagramDocument===selection.reviewId&&
     button.dataset.diagramId===selection.diagramId&&button.dataset.diagramDecision===selection.decision);
    selected?.focus({preventScroll:true});
   }
  }catch(error){
   status.hidden=false;
   status.textContent=error.message;
   recordDocumentationFailure(p,label,error);
  }finally{
   for(const attribute of ['data-preparing','data-preparing-documents','data-preparing-workflows','data-processing'])drawer.removeAttribute(attribute);
   busy=false;
   updateDocumentationActions();
  }
 }
 refreshForm.onsubmit=event=>{
  event.preventDefault();
  return runRefreshAction('refreshdocumentation',{
   documents:refreshForm.elements.documents.checked,workflows:refreshForm.elements.workflows.checked,
   diagramFocus:refreshForm.elements.workflows.checked?refreshForm.elements.diagramFocus.value:'auto',
   failedOnly:refreshForm.elements.documents.checked&&refreshForm.elements.documentPages.value==='retry',
   workflowFailedOnly:false,
   skipDocumentKeys:[...skipped.document],
   skipWorkflowDocumentIds:[...skipped.workflow],
  },'Preparing Updates');
 };
 drawer.addEventListener('click',retryPage);
 function updateSkippedCheck(row){
  const scope=row.dataset.failedCheck;
  const retry=row.querySelector('[data-retry-'+scope+']');
  const isSkipped=skipped[scope].has(retry.dataset[scope==='document'?'retryDocument':'retryWorkflow']);
  row.querySelector('[data-skip-check]').setAttribute('aria-pressed',String(isSkipped));
 }
 drawer.addEventListener('click',event=>{
  const button=event.target.closest('[data-skip-check]');
  if(!button||busy||dashboardUpdate?.operation)return;
  const row=button.closest('[data-failed-check]');
  const scope=row.dataset.failedCheck;
  const key=row.querySelector('[data-retry-'+scope+']').getAttribute('data-retry-'+scope);
  if(skipped[scope].has(key))skipped[scope].delete(key);
  else skipped[scope].add(key);
  updateSkippedCheck(row);
 });
 function retryPage(event){
  const button=event.target.closest('[data-retry-document],[data-retry-workflow]');
  if(!button||!drawer.isConnected||busy||dashboardUpdate?.operation)return;
  const {retryDocument,retryWorkflow}=button.dataset;
  if(retryDocument!==undefined)skipped.document.delete(retryDocument);
  if(retryWorkflow!==undefined)skipped.workflow.delete(retryWorkflow);
  drawer.querySelectorAll('[data-failed-check]').forEach(updateSkippedCheck);
  if(!drawer.open)drawer.showModal();
  if(retryWorkflow!==undefined)expandedDiagramReviews.add(retryWorkflow);
  for(const row of drawer.querySelectorAll('[data-refresh-page],[data-workflow-page]')){
   if(row.dataset.refreshPage===retryDocument&&retryDocument!==undefined||
      row.dataset.workflowPage===retryWorkflow&&retryWorkflow!==undefined)row.open=true;
  }
  return runRefreshAction('refreshdocumentation',{failedOnly:true,documents:retryDocument!==undefined,
   workflows:retryWorkflow!==undefined,documentKey:retryDocument,workflowDocumentId:retryWorkflow,
   diagramFocus:retryWorkflow!==undefined?refreshForm.elements.diagramFocus.value:'auto'},'Retrying page check');
 }
 syncForm.onsubmit=event=>{
  event.preventDefault();
  if(el('syncDocumentation').disabled)return;
  const selection={publishKeys:[],refreshKeys:[],workflowReviews:[]};
  for(const control of drawer.querySelectorAll('[data-refresh-action]')){
   const key=control.dataset.refreshAction;
   if(control.value==='publish')selection.publishKeys.push(key);
   if(control.value==='refresh')selection.refreshKeys.push(key);
  }
  for(const review of drawer.querySelectorAll('[data-workflow-hash]')){
   if(review.querySelector('[data-workflow-choice="accept"]'))
    selection.workflowReviews.push({reviewId:review.dataset.diagramDocument,reviewHash:review.dataset.workflowHash});
  }
  if(Object.values(selection).some(keys=>keys.length))
   return runRefreshAction('syncdocumentation',selection,'Processing selected changes…');
  const status=el('refreshScopeStatus');
  status.hidden=false;
  status.textContent='All changes skipped.';
 };
 drawer.querySelectorAll('[data-refresh-decision]').forEach(form=>form.onsubmit=event=>{
  event.preventDefault();
  return runRefreshAction('reviewdocumentationrefresh',refreshReviewDecision(form),'Saving document review…');
 });
 function selectStage(index){
  if(index===selected)return;
  const project=current?.id===p.id?current:p;
  history.replaceState(null,'',dest(project,'Documentation')+(index===researchTab?'/research':''));
  if(index!==researchTab)documentationTab.set(project.id,{stage:project.content.documentation.stage,selected:index});
  renderDocumentation(project,b);
  el('documentationTab'+index).focus();
 }
 b.querySelectorAll('[data-documentation-tab]').forEach(button=>{
  button.onclick=()=>selectStage(Number(button.dataset.documentationTab));
  button.onkeydown=event=>{
   const order=[researchTab,...stageOrder],position=order.indexOf(selected);
   const index={ArrowLeft:order[(position+order.length-1)%order.length],ArrowRight:order[(position+1)%order.length],Home:researchTab,End:3}[event.key];
   if(index===undefined)return;
   event.preventDefault();
   selectStage(index);
  };
 });
 renderDiagramReviews(p,b,runRefreshAction,documentGroups,pages,skipped.workflow);
 updateDocumentationActions(p);
 if(selected===researchTab){renderResearch(p,el('documentationStagePanel'));return;}
 const stage=groups[selected];
 const inStage=key=>key.startsWith(stage.prefix+'/')||(stage.prefix==='pm'&&key==='validation/report');
 const activeStage=selected===r.stage;
 const activeAssumptions=(p.content.assumptions||[]).filter(item=>!item.retired&&!item.superseded_by);
 const pendingAssumptions=pendingAssumptionCount(p);
 const {keys,manualPages}=stage;
 const pendingDependencies=p.dashboardProgress?.pendingDependencies??{};
 const waiting=r.pendingOwners??(r.pendingOwner?{[r.pendingOwner.key]:r.pendingOwner.questions}:{});
 const stageQuestions=Object.entries(waiting).filter(([key])=>inStage(key));
 const draftKey=(key,question)=>'autopm:artifact-answer:'+JSON.stringify([session?.login,p.id,key,question]);
 const canGenerate=p.dashboardProgress?.runnable??true;
 const actions=!activeStage?'':(r.status==='generating'?'<button id="generate" class="primary"'+
  (canGenerate?'':' aria-describedby="generationBlocked"')+
  (p.dashboardOperation||!canGenerate?' disabled data-unavailable':'')+'>'+
  (canGenerate&&p.dashboardProgress?.batchRunnable===false?'Retry failed artifact':'Generate remaining artifacts')+'</button>':'')+
  (r.status==='in_review'&&r.stageVersion===2&&['functional','ux'].includes(stage.prefix)?(stage.prefix==='functional'?btn('approveFunctional','Approve Functional and continue',true):''):r.status==='in_review'&&!canApprovePublication?btn('generate','Continue drafting',true):'');
 el('documentationStagePanel').innerHTML='<section class="artifactStage"><header class="artifactStageHeader">'+
  '<h2>'+esc(stage.label)+' artifacts</h2>'+
  '<div class="artifactActions">'+actions+'<button type="button" id="showDocumentationPage" aria-haspopup="dialog" aria-controls="documentationPagePanel">Add Page</button>'+
  '<button type="button" id="showAssumptionReview" aria-haspopup="dialog" aria-controls="assumptionReviewPanel">'+
  assumptionReviewLabel(pendingAssumptions)+'</button></div></header>'+
  '<dialog id="assumptionReviewPanel" class="wpDrawer assumptionDrawer" aria-labelledby="assumptionReviewHeading">'+
  '<header class="assumptionDrawerHeader"><div><h2 id="assumptionReviewHeading">Assumptions</h2>'+
  '<p id="assumptionReviewCount" aria-live="polite"'+(pendingAssumptions?'>'+pendingAssumptions+' pending review':' hidden>')+'</p>'+
  '<span id="assumptionBulkError" class="assumptionError" role="status"></span></div>'+
  '<div class="artifactActions">'+(pendingAssumptions?'<button type="button" id="approveAllAssumptions" class="primary">Approve all</button>':'')+
  '<button type="button" id="closeAssumptionReview" autofocus>Close</button></div></header>'+
  '<div class="assumptionList">'+
  (activeAssumptions.length?activeAssumptions.map(item=>{
   const approved=item.reviewStatus==='approved';
   return '<article class="assumptionCard"><p class="assumptionMeta">'+esc(item.evidence_id)+
    ' · '+esc(item.artifact_key?artifactTitle(item.artifact_key):'Project-wide')+'</p>'+
    '<h3>'+esc(item.title)+'</h3><p class="assumptionStatement">'+esc(item.snippet)+'</p>'+
    (item.url?'<p>'+link(item.url,'Source')+'</p>':'')+
    '<footer><button type="button" data-open-assumption-revision aria-expanded="false" aria-controls="revise-'+esc(item.evidence_id)+'">Revise</button>'+
    (item.origin==='llm'?'<span class="assumptionError" role="status"></span>'+
    '<button type="button" data-approve-assumption="'+esc(item.evidence_id)+'" aria-disabled="'+approved+'">'+
    (approved?'Approved':'Approve')+'</button>':'')+'</footer>'+
    '<form class="assumptionRevision" id="revise-'+esc(item.evidence_id)+'" data-assumption-revision="'+esc(item.evidence_id)+'" hidden>'+
    '<label>Title<input name="title" maxlength="180" required value="'+esc(item.title)+'"></label>'+
    '<label>Assumption<textarea name="snippet" maxlength="2000" rows="4" required>'+esc(item.snippet)+'</textarea></label>'+
    '<label>Source URL (optional)<input name="url" type="url" maxlength="1500" value="'+esc(item.url)+'"></label>'+
    '<button type="submit">Save revision</button><p class="assumptionError" role="status"></p></form></article>';
  }).join(''):'<p class="assumptionEmpty">No active assumptions.</p>')+'</div></dialog>'+
  '<dialog id="documentationPagePanel" class="wpDrawer documentationPagePanel" aria-labelledby="documentationPageHeading">'+
  '<header><h2 id="documentationPageHeading">Add documentation page</h2><button type="button" id="closeDocumentationPage">Close</button></header>'+
  '<form id="addDocumentationPage"><label>Category<select name="category" required>'+
  documentationStages.filter(stage=>r.stageVersion===2||stage.prefix!=='ux').map(({prefix,label})=>'<option value="'+prefix+'"'+(prefix===stage.prefix?' selected':'')+'>'+esc(label)+'</option>').join('')+
  '</select></label><label>Page title<input name="title" required maxlength="160" autofocus></label>'+
  '<label>Briefly describe what this page should include<textarea name="brief" required maxlength="32000" rows="7"></textarea></label>'+
  '<div class="artifactActions"><button type="submit" class="primary">Add topic</button></div>'+
  '</form></dialog>'+
  (activeStage&&r.status==='generating'&&!canGenerate?'<p id="generationBlocked" class="muted">'+
    'Check the pending pages below for their prerequisites.</p>':'')+
  '<div class="artifactList">'+(keys.length?keys.map((key,i)=>{
   const versions=(r.artifacts[key]||[]).slice().reverse();
   const approvedVersion=r.approved[key];
   const approvedBody=r.artifacts[key]?.[approvedVersion-1]?.body??'';
   const conditionalApproval=/^[ \t]*(?:[-*][ \t]+|\d+\.[ \t]+)?(?:\*\*)?BLOCKING[ \t]*:/im.test(approvedBody);
   const publishedVersion=r.publishedVersions?.[key];
   const needsPublish=!r.exports?.[key]||(publishedVersion!==undefined?publishedVersion!==approvedVersion:
    ['human','merge'].includes(r.artifacts[key]?.[approvedVersion-1]?.origin));
   const stale=r.stale[key],failure=r.failures[key];
   const rejected=r.rejectedDrafts?.[key];
   const dependencies=pendingDependencies[key]||[];
   const canRetry=activeStage&&r.status==='generating'&&failure&&!Object.hasOwn(waiting,key)&&!dependencies.length;
   const status=failure?'Needs attention':stale?'Refresh recommended':Object.hasOwn(waiting,key)?'Awaiting answers':
    dependencies.length?'Blocked':Object.hasOwn(r.comments||{},key)?'Changes requested':approvedVersion?(conditionalApproval?'Approved conditionally':'Approved'):
    versions.length?(hasPendingDraftAssumptions(p,key,versions[0].body)?'Awaiting assumption approval':'Draft ready'):'Pending';
   const body=versions.map((v,index)=>'<details class="artifactVersion"'+(index===0?' open':'')+'><summary>'+
    esc('Version '+v.version+' · '+({llm:'AI draft',human:'Human edit'}[v.origin]||artifactTitle(v.origin||'saved version')))+'</summary>'+
    (key.endsWith('.json')?'<pre>'+esc(v.body)+'</pre>':'<div class="artifactDocument">'+markdown(v.body)+'</div>')+'</details>').join('');
   return '<details class="artifactItem" data-artifact-page="'+esc(key)+'"><summary><span>'+esc(artifactTitle(key))+'</span>'+
    '<span class="artifactStatus'+(failure?' artifactStatusError':stale?' artifactStatusRefresh':'')+'"'+
    (status==='Awaiting assumption approval'?' data-awaiting-assumptions aria-live="polite"':'')+'>'+status+'</span></summary>'+
    '<div class="artifactDetails">'+(r.stagedPages?.[key]?'<p>'+esc(r.stagedPages[key].brief)+'</p>':'')+body+
    artifactReviewFindings(versions[0]?.reviewFindings)+
    (stale&&key!=='validation/report'&&!candidates.has(key)&&r.approved[key]?refreshFollowupForm(key,refreshReviews[key]??{}):'')+
    pageDiagramPickers(r.exports?.[key])+
    (failure?'<p class="error diagnosticText">'+esc(failure)+'</p>'+
     (isModelLaneQuarantine({message:failure})?modelLaneRecoveryButton:''):'')+
    (dependencies.length?'<p>Waiting for '+esc(dependencies.map(artifactTitle).join(', '))+'.</p>':'')+
    (failure&&rejected?.markdown?'<details class="artifactVersion" open><summary>Partial draft &middot; Validation incomplete</summary>'+
     '<div class="artifactDocument">'+markdown(rejected.markdown)+'</div></details>':'')+
    (canRetry?
     (!key.startsWith('functional/features/')?'':rejected?.criteria?.length?'<h3>Generated acceptance criteria</h3><ul>'+rejected.criteria.map(row=>
      '<li><strong>'+esc(row.id||'Missing ID')+'</strong> '+esc(row.text||'Missing criterion text')+'</li>').join('')+'</ul>':
      '<p>The model did not generate usable criteria. Retry to have the app generate them.</p>')+
     '<button type="button" data-failed-artifact="'+i+'" aria-haspopup="dialog"'+
     (p.dashboardOperation?' disabled data-unavailable':'')+'>Retry artifact…</button>':'')+
    (r.status==='in_review'&&r.manifest.includes(key)?'<label>Request changes<textarea data-comment="'+i+'"></textarea></label>'+
     '<button data-redraft="'+i+'">Queue page redraft</button>':'')+
    (r.approved[key]&&(r.status!=='exporting'||r.exports?.[key])?'<form data-documentation-key="'+esc(key)+'" data-documentation-operation="publishdocumentationpage">'+
     '<div class="artifactActions artifactPageActions">'+
     (key!=='validation/report'&&(r.status==='approved'||(r.stage===3&&['generating','in_review'].includes(r.status)))?
      (versions[0]?.data===null?'<button type="button" data-edit="'+i+'">Edit</button>':'')+
      '<button type="button" data-refresh="'+i+'">Propose refresh</button>':'')+
     '<button type="submit"'+(needsPublish?'':' disabled data-unavailable title="This version is already in Outline."')+'>Publish to Outline</button>'+
     (r.exports?.[key]?docLink(p,{id:r.exports[key],title:'Open in Outline ↗'}):'')+
     '</div></form>':'')+
    '</div></details>';
  }).join(''):manualPages.length?'':'<p class="muted">'+(selected>r.stage?'This stage opens after the preceding stage is approved.':'No artifacts are listed for this stage yet.')+'</p>')+
  manualPages.map(([id,page])=>{
   const questions=page.questions||[];
   const isPublished=page.id&&(page.publishedText??page.text)===page.text;
   const needsRefresh=Boolean(r.stale['manual:'+id]);
   const status=needsRefresh?'Refresh recommended':isPublished?'Published':
    page.text?'Draft ready':questions.length?'Awaiting answers':'Topic';
   const operation=page.text?'publishdocumentationpage':'generatedocumentationpage';
   return '<details class="artifactItem"'+(page.id?'':' open')+'><summary><span>'+esc(page.title)+'</span>'+
    '<span class="artifactStatus'+(needsRefresh?' artifactStatusRefresh':'')+'">'+status+'</span></summary><div class="artifactDetails">'+
    (page.brief?'<p>'+esc(page.brief)+'</p>':'')+
    (page.id?'<p>'+docLink(p,{...page,title:'Open in Outline ↗'})+'</p>':'')+
    (page.text?'<div class="artifactDocument">'+markdown(page.text)+'</div>':'')+
    (needsRefresh&&page.id&&!candidates.has('manual:'+id)?refreshFollowupForm('manual:'+id,refreshReviews['manual:'+id]??{}):'')+
    pageDiagramPickers(page.id)+
    '<form data-documentation-topic="'+esc(id)+'" data-documentation-operation="'+operation+'">'+
     questions.map(question=>'<label>'+esc(question)+'<textarea name="answer" required maxlength="4000"></textarea></label>').join('')+
     '<button type="submit" class="primary"'+(isPublished?' disabled data-unavailable title="This version is already in Outline."':'')+'>'+
     (page.text?'Publish to Outline':questions.length?'Submit answers':'Generate page')+
     '</button></form>'+
    (page.text?'<details><summary>Edit page</summary><form data-documentation-topic="'+esc(id)+
     '" data-documentation-operation="editdocumentationpage"><label>Page content<textarea name="content" rows="10" maxlength="32000" required>'+
     esc(page.text)+'</textarea></label><button type="submit">Save version</button></form></details>':'')+
    '</div></details>';
  }).join('')+'</div>'+
  (selected===3&&r.status==='in_review'&&r.validation?.some(finding=>finding.category!=='Financial evidence')?'<label>G4 waiver rationale<textarea id="waiver"></textarea></label>':'')+
  '</section>'+
  Object.values(r.proposals).filter(item=>item.status==='pending'&&inStage(item.key)).map(item=>section('Refresh proposal · '+item.key,
   artifactReviewFindings(item.reviewFindings)+(item.data!=null&&!item.key.endsWith('.json')?
    '<details><summary>Proposed structured data</summary><pre>'+esc(JSON.stringify(item.data,null,2))+'</pre></details>':'')+
   '<div data-hunks="'+esc(item.id)+'">'+(item.hunks||[]).map((h,i)=>'<label>'+
    (item.data!=null?'Change at line ':'<input type="checkbox" value="'+i+'"> Accept change at line ')+(h.at+1)+
    (item.humanEdited?' · human-edited artifact':'')+'</label><pre>'+esc(h.remove.map(line=>'- '+line).concat(h.insert.map(line=>'+ '+line)).join('\n'))+'</pre>').join('')+'</div>'+
   '<button data-accept="'+item.id+'">'+(item.data!=null?'Apply full refresh':'Apply selected changes')+'</button> <button data-reject="'+item.id+'">Reject</button>')).join('')+
  (selected===2&&Object.keys(r.setupTasks).length?section('Setup checklist',Object.values(r.setupTasks).map(task=>details(task.id+' '+task.title,
   '<pre>'+esc(task.steps)+'</pre><p>'+esc(task.verification)+'</p><button data-task="'+task.id+'">'+(task.complete?'Reopen':'Mark complete')+'</button>')).join('')):'')+
  (stageQuestions.length?'<section class="evidenceSection"><h2>Open questions</h2><div class="evidenceGroups">'+
   stageQuestions.map(([key,questions])=>'<form class="evidenceQuestions" data-artifact-questions="'+esc(key)+'">'+
    '<h3>'+esc(artifactTitle(key))+'</h3>'+
    questions.map(question=>'<label>'+esc(question)+'<textarea data-owner-answer required maxlength="2000">'+
     esc(readArtifactAnswerDraft(draftKey(key,question)))+'</textarea></label>').join('')+
    '<div class="artifactActions"><button type="submit" class="primary" data-queue-answer>Save answers and continue</button>'+
    '<button type="button" data-queue-answer data-use-assumptions>Continue with assumptions</button></div></form>').join('')+
   '</div></section>':'');
 if(stage.prefix==='ux')mountUxDelivery(p,stagePanel);
 el('documentationStagePanel').querySelectorAll('[data-refresh-decision]').forEach(form=>form.onsubmit=event=>{
  event.preventDefault();
  return action('reviewdocumentationrefresh',refreshReviewDecision(form),'Saving document review…');
 });
 const assumptionPanel=el('assumptionReviewPanel');
 on('showAssumptionReview',()=>assumptionPanel.showModal());
 on('closeAssumptionReview',()=>assumptionPanel.close());
 for(const button of assumptionPanel.querySelectorAll('[data-open-assumption-revision]')){
  button.onclick=()=>{
   const form=el(button.getAttribute('aria-controls'));
   form.hidden=!form.hidden;
   button.setAttribute('aria-expanded',String(!form.hidden));
   if(!form.hidden)form.elements.namedItem('title').focus();
  };
 }
 for(const form of assumptionPanel.querySelectorAll('[data-assumption-revision]')){
  form.onsubmit=async event=>{
   event.preventDefault();
   if(busy||current?.id!==p.id)return;
   const evidenceId=form.dataset.assumptionRevision;
   const fields=new FormData(form);
   const button=form.querySelector('button'),notice=form.querySelector('[role="status"]');
   busy=button.disabled=true;
   notice.textContent='Saving revision…';
   try{
    const updated=await api('features/'+p.id+'/assumption',{
     version:current.version,publicationEpoch:current.publicationEpoch,evidenceId,
     title:fields.get('title'),snippet:fields.get('snippet'),url:fields.get('url'),
    });
    if(!assumptionPanel.isConnected||current?.id!==p.id)return;
    const wasOpen=assumptionPanel.open;
    const scrollTop=assumptionPanel.querySelector('.assumptionList').scrollTop;
    const replacement=updated.content.assumptions.find(item=>item.evidence_id===evidenceId)?.superseded_by;
    if(wasOpen)assumptionPanel.close();
    current=updated;
    renderDocumentation(updated,b);
    if(wasOpen){
     const panel=el('assumptionReviewPanel');
     panel.showModal();
     panel.querySelector('.assumptionList').scrollTop=scrollTop;
     const revised=[...panel.querySelectorAll('[data-assumption-revision]')].find(form=>form.dataset.assumptionRevision===replacement);
     revised?.closest('.assumptionCard').querySelector('[data-open-assumption-revision]').focus();
    }
   }catch(error){notice.textContent=error.message;}
   finally{busy=button.disabled=false;}
  };
 }
 const bulkApprove=el('approveAllAssumptions');
 assumptionPanel.querySelectorAll('[data-approve-assumption], #approveAllAssumptions').forEach(button=>button.onclick=async()=>{
  if(busy||button.getAttribute('aria-disabled')==='true'||current?.id!==p.id)return;
  const bulk=button===bulkApprove;
  const errorMessage=bulk?el('assumptionBulkError'):button.parentElement.querySelector('.assumptionError');
  errorMessage.textContent='';
  busy=true;
  button.setAttribute('aria-disabled','true');
  button.textContent='Approving…';
  try{
   const updated=await api('features/'+p.id+'/assumption',{
    version:current.version,publicationEpoch:current.publicationEpoch,
    ...(bulk?{approveAll:true}:{evidenceId:button.dataset.approveAssumption,approve:true}),
   });
   applyAssumptionApproval(updated,p.id,b);
  }catch(error){
   button.textContent=bulk?'Approve all':'Approve';
   button.setAttribute('aria-disabled','false');
   errorMessage.textContent=error.message;
  }finally{busy=false;updateDocumentationActions();}
 });
 const addPage=el('addDocumentationPage');
 const pagePanel=el('documentationPagePanel');
 const pageRequestId=crypto.randomUUID();
 on('showDocumentationPage',()=>{
  addPage.elements.namedItem('category').value=stage.prefix;
  pagePanel.showModal();
 });
 on('closeDocumentationPage',()=>pagePanel.close());
 addPage.onsubmit=async event=>{
  event.preventDefault();
  if(busy)return;
  const button=addPage.querySelector('button');
  button.disabled=true;
  busy=true;
  updateDocumentationActions(p);
  try{
   const fields=new FormData(addPage);
   const category=fields.get('category');
   const updated=await api('features/'+p.id+'/adddocumentationpage',{version:p.version,category,requestId:pageRequestId,
    title:fields.get('title'),brief:fields.get('brief')});
   if(addPage.isConnected){
    documentationTab.set(p.id,{stage:updated.content.documentation.stage,
     selected:documentationStages.findIndex(item=>item.prefix===category)});
    pagePanel.close();
    await route();
   }
  }catch(error){recordDocumentationFailure(p,'Add documentation topic',error);}
  finally{busy=false;button.disabled=false;updateDocumentationActions();}
 };
 b.querySelectorAll('[data-documentation-operation]').forEach(form=>form.onsubmit=async event=>{
  event.preventDefault();
  if(busy)return;
  const button=form.querySelector('button[type="submit"]');
  const operation=form.dataset.documentationOperation;
  button.disabled=true;
  busy=true;
  updateDocumentationActions(p);
  try{
   const fields=new FormData(form);
   const path='features/'+p.id+'/'+operation;
   const request={version:p.version,requestId:form.dataset.documentationTopic,key:form.dataset.documentationKey,
    answers:fields.getAll('answer'),content:fields.get('content')??undefined};
   const submit=async(body)=>resolveN8nResult(p.id,await api(path,{...body,n8nRequestId:crypto.randomUUID()}),
    n8nProgress(el('status'),'Processing documentation…'));
   let result=await submit(request);
   while(result.state==='confirm'){
    if(!window.confirm('“'+result.title+'” already exists in Outline. Move it to the project Archive and publish this version?'))return;
    result=await submit({...request,confirmation:{id:result.id,revision:result.revision}});
   }
   if(result.state==='unchanged')return;
   if(form.isConnected)await route();
  }catch(error){recordDocumentationFailure(p,operation,error);}
  finally{busy=false;button.disabled=false;updateDocumentationActions();}
 });
 const gate='G'+(r.stage+1);
 function generateArtifacts(){
  return work('Generating stage artifacts.',async()=>{
   if(current?.id===p.id){
    const result=await api('features/'+p.id+'/generate',{version:current.version,batch:true,n8nRequestId:crypto.randomUUID()});
    const saved=await resolveN8nResult(p.id,result,operation=>{
     if(dashboardWork?.projectId===p.id&&operation.executionUrl){
      dashboardWork.executionUrl=operation.executionUrl;
      if(current?.id===p.id)renderDashboardActivity();
     }
    });
    if(current?.id===p.id)current=saved;
   }
   if(current?.id===p.id)await route();
  },{allowQueuedAnswers:true});
 }
 bindArtifactRetries(b,p,keys,generateArtifacts);
 on('approveFunctional',()=>action('gate',{gate,decision:'approve'},'Approving Functional documentation.'));
 b.querySelectorAll('[data-artifact-questions]').forEach(form=>{
  const key=form.dataset.artifactQuestions;
  const fields=[...form.querySelectorAll('[data-owner-answer]')];
  const buttons=[...form.querySelectorAll('[data-queue-answer]')];
  const setQueued=()=>{
   fields.forEach(field=>field.readOnly=true);
   buttons.forEach(button=>{
    button.textContent='Answer Queued';
    button.dataset.unavailable='';
    button.disabled=true;
   });
  };
  if(p.queuedArtifactAnswers?.includes(key))setQueued();
  fields.forEach((field,index)=>field.oninput=()=>writeArtifactAnswerDraft(draftKey(key,waiting[key][index]),field.value));
  async function enqueue(answers){
   if(buttons.some(button=>button.disabled))return;
   buttons.forEach(button=>{button.disabled=true;button.dataset.unavailable='';});
   try{
    await api('features/'+p.id+'/queueartifactanswer',{key,questions:waiting[key],...answers});
    waiting[key].forEach(question=>writeArtifactAnswerDraft(draftKey(key,question),''));
    setQueued();
   }catch(error){
    el('status').textContent=error.message;
    buttons.forEach(button=>{delete button.dataset.unavailable;button.disabled=false;});
   }
  }
  form.onsubmit=event=>{
   event.preventDefault();
   void enqueue({values:fields.map(field=>field.value)});
  };
  form.querySelector('[data-use-assumptions]').onclick=()=>enqueue({useAssumptions:true});
 });
 b.querySelectorAll('[data-redraft]').forEach(button=>button.onclick=async()=>{
  const index=button.dataset.redraft;
  const field=b.querySelector('[data-comment="'+index+'"]');
  if(!field.value.trim()){field.focus();return;}
  await action('gate',{gate,decision:'request_changes',comments:{[keys[index]]:field.value}},'Saving page details for redraft.');
 });
 for(const [control,operation] of [['edit','editartifact'],['refresh','propose']]){
  b.querySelectorAll('[data-'+control+']').forEach(button=>button.onclick=()=>{
   const key=keys[button.dataset[control]],edit=control==='edit';
   const field=document.createElement('textarea');field.rows=edit?12:3;
   if(edit)field.value=r.artifacts[key][r.approved[key]-1].body;else field.placeholder='Add verified details, decisions, or source excerpts for this page';
   const submit=document.createElement('button');submit.type='button';submit.textContent=edit?'Save version':'Generate proposal';
   submit.onclick=()=>action(operation,{key,[edit?'content':'note']:field.value},'Updating artifact.');
   button.replaceWith(field,submit);
  });
 }
 for(const decision of ['accept','reject']){
  b.querySelectorAll('[data-'+decision+']').forEach(button=>button.onclick=()=>{
   const id=button.dataset[decision];
   const hunks=r.proposals[id].data!=null?(r.proposals[id].hunks||[]).map((_,index)=>index):
    [...b.querySelector('[data-hunks="'+id+'"]').querySelectorAll('input:checked')].map(input=>Number(input.value));
   action('proposal',{id,accept:decision==='accept',hunks},'Recording proposal decision.');
  });
 }
 b.querySelectorAll('[data-task]').forEach(button=>button.onclick=()=>action('setuptask',
  {id:button.dataset.task,complete:!r.setupTasks[button.dataset.task].complete},'Updating setup task.'));

}

states.documentation='Staged documentation';
let dashboardStream=null,dashboardUpdate=null,dashboardConnection='Connecting…';
let dashboardRefresh;
let dashboardWidth=68;
let epicQueueWidth=32;
const epicChatDrafts=new Map();
function closeDashboardStream(){
 dashboardStream?.close();
 clearTimeout(dashboardRefresh);
 dashboardStream=null;
 dashboardUpdate=null;
 dashboardConnection='Connecting…';
}
function dashboardSnapshot(p){
 return {progress:p.dashboardProgress||{state:p.state},operation:p.dashboardOperation,events:(p.events||[]).slice(0,15).map(event=>{
  const detail=event.detail||{};
  return {...event,subject:detail.title||detail.page||detail.key||detail.gate||detail.operation,
   artifactKey:detail.key||detail.artifact_key,explanation:detail.error||detail.reason};
 })};
}
function activityArtifact(event){
 return [event.artifactKey,event.detail?.key,event.detail?.artifact_key,event.subject?.split(' — ')[0]].find(value=>
  /^(thesis|functional|technical|pm|validation)\/[a-z0-9._/-]+$/i.test(value||''));
}
function activityArtifactLabel(key){
 if(key==='web-search')return 'Web Search';
 if(key.startsWith('functional/features/'))return artifactTitle(key);
 const stage={thesis:'Thesis',functional:'Functional',technical:'Technical',pm:'Project management',validation:'Validation'};
 return key.replace(/\.json$/i,'').split('/').map((part,index)=>
  index===0?stage[part.toLowerCase()]:part.replace(/[-_]/g,' ').replace(/\b(api|qa|ui|ux|hld|lld|rag)\b/gi,word=>word.toUpperCase())
 ).join(' ');
}
function groupActivity(events){
 const groups=new Map();
 for(const event of events){
  const key=event.actor==='web search agent'?'web-search':activityArtifact(event)||event;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(event);
 }
 return [...groups].map(([key,entries])=>[typeof key==='string'?key:null,entries]);
}
function activityTime(at){
 const date=new Date(at);
 return '<time datetime="'+esc(at)+'" title="'+esc(date.toLocaleString())+'">'+
  esc(date.toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'}))+'</time>';
}
function activitySubject(event,key){
 return event.subject===key?'':event.subject?.replace(key+' — ','');
}
function hasPublishedDocumentation(project){
 const content=project?.content;
 return Object.values(content?.documentation?.exports??{}).some(Boolean)||
  (content?.pages??[]).some(page=>Boolean(page.id));
}
function updateDocumentationActions(project=current){
 const hasPublishedPage=hasPublishedDocumentation(project);
 const run=project?.content?.documentation;
 const operation=dashboardUpdate?dashboardUpdate.operation:project?.dashboardOperation;
 const canRefresh=hasPublishedPage&&run?.status!=='exporting';
 const unavailable=!canRefresh||busy||Boolean(operation);
 const refresh=el('refreshDocumentation');
 if(!refresh)return;
 const publishReady=run?.status==='exporting'||(run?.status==='in_review'&&run.stage===3);
 const toolbarUnavailable=!canRefresh&&(!publishReady||busy||Boolean(operation));
 refresh.hidden=!canRefresh&&!publishReady;
 refresh.disabled=toolbarUnavailable;
 refresh.toggleAttribute('data-unavailable',toolbarUnavailable);
 refresh.title=!canRefresh&&!publishReady?'Available when documentation is ready for publication':'';
 const refreshForm=el('refreshScopeForm');
 const drawer=el('refreshScopeDrawer');
 refreshForm.elements.documentPages.disabled=unavailable||!refreshForm.elements.documents.checked;
 refreshForm.elements.diagramFocus.disabled=unavailable||!refreshForm.elements.workflows.checked;
 const preparing=operation?.name==='refreshdocumentation'||drawer.hasAttribute('data-preparing');
 for(const flag of drawer.querySelectorAll('[data-refresh-flag]')){
  const scope=flag.dataset.refreshFlag;
  const requested=(preparing&&(drawer.hasAttribute('data-preparing-'+scope)||operation?.refreshScope?.[scope]))||
   (scope==='workflows'&&operation?.name==='diagramprepare');
  const idleLabel=flag.dataset.idleLabel;
  const label=requested?(idleLabel==='Check incomplete'?'Checks in Progress':'Refresh in progress'):idleLabel;
  if(flag.textContent!==label)flag.textContent=label;
 }
 const operationStatus=el('refreshOperationStatus');
 operationStatus.hidden=!operation||busy||preparing;
 operationStatus.textContent=operation?documentationRefreshProgress({operation})||'A project operation is running. The panel will update when it finishes.':'';
 drawer.querySelector('form[method="dialog"] button').disabled=busy;
 drawer.querySelectorAll('.refreshReviewContent').forEach(node=>{node.inert=unavailable;});
 const prepare=el('prepareDocumentation');
 prepare.firstElementChild.hidden=preparing;
 prepare.lastElementChild.hidden=!preparing;
 const progress=el('prepareDocumentationProgress');
 const refreshOperation=operation?.name==='refreshdocumentation'?operation:null;
 const phase=refreshOperation?.refreshPhase??(drawer.hasAttribute('data-preparing-documents')?'documents':
  drawer.hasAttribute('data-preparing-workflows')?'workflows':null);
 const detail=refreshOperation?.refreshProgress;
 const progressText=phase?(phase==='workflows'?'Workflow diagrams':'Documents')+' · '+
  (detail?detail.checked+' of '+detail.total+' pages checked':'Starting check…'):'';
 progress.hidden=!preparing||!progressText;
 const progressLabel=el('prepareDocumentationProgressText');
 if(progressLabel.textContent!==progressText)progressLabel.textContent=progressText;
 const bar=progress.querySelector('progress');
 if(detail){
  bar.max=Math.max(1,detail.total);
  bar.value=detail.total?detail.checked:1;
 }else bar.removeAttribute('value');
 prepare.disabled=unavailable||
  (!refreshForm.elements.documents.checked&&!refreshForm.elements.workflows.checked);
 const changes=[...drawer.querySelectorAll('[data-refresh-action]')];
 const workflowChoices=[...drawer.querySelectorAll('[data-workflow-choice]')];
 const incomplete=changes.some(control=>!control.value)||workflowChoices.some(group=>!group.dataset.workflowChoice);
 const process=el('syncDocumentation');
 const processing=operation?.name==='syncdocumentation'||drawer.hasAttribute('data-processing');
 process.disabled=processing||unavailable||!(changes.length||workflowChoices.length)||incomplete;
 const processLabel=processing?'Processing Changes…':'Process Changes';
 if(process.textContent!==processLabel)process.textContent=processLabel;
 process.toggleAttribute('data-unavailable',process.disabled);
 el('processChangesHint').hidden=!incomplete;
}
function documentationRefreshProgress(snapshot){
 const {operation,events=[]}=snapshot||{};
 if(operation?.diagramCheckProgress){
  const {checked,total}=operation.diagramCheckProgress;
  return 'Workflow diagrams · '+checked+' of '+total+' pages checked';
 }
 if(operation?.name==='refreshdocumentation'||operation?.refreshProgress){
  const progress=operation.refreshProgress;
  return progress?'Checked '+progress.checked+' of '+progress.total+' pages':'';
 }
 return events.find(event=>event.action==='Checked documentation impact')?.subject??'';
}
function publicationExecutionProgress(operation,events=[]){
 const check=operation?.diagramCheckProgress;
 if(check)return {label:'Checking Mermaid workflow diagrams',phase:'Documentation exported · checking Mermaid diagrams',
  status:'Running',detail:check.checked+' of '+check.total+' pages checked'+(check.title?' · '+check.title:''),
  complete:check.checked,total:check.total};
 if(operation)return null;
 const last=events.find(event=>['Checked newly published pages for workflow diagrams','Workflow diagram check stopped'].includes(event.action));
 if(!last)return null;
 const detail=last.detail??{};
 const stopped=last.action==='Workflow diagram check stopped';
 return {label:stopped?'Mermaid diagram check stopped':'Mermaid diagram check completed',
  phase:stopped?'Documentation exported · diagram check needs attention':'Documentation exported · diagram check completed',
  status:stopped?'Stopped':detail.incomplete?'Completed with issues':detail.awaitingReview?'Awaiting diagram review':'Completed',
  detail:stopped?(last.explanation||detail.reason||'Check Activity Log for details.'):
   (detail.title||last.subject||'')+(detail.awaitingReview?' · Review and approve proposed diagrams.':''),
  complete:detail.checked,total:detail.total};
}
function renderDashboardActivity(){
 updateDocumentationActions();
 const panel=el('dashboardActivity');
 if(!panel)return;
 panel.querySelector('.dashboardConnection').textContent=dashboardConnection;
 const {progress,events=[],operation}=dashboardUpdate||{};
 const publicationProgress=publicationExecutionProgress(operation,events);
 const generate=el('generate');
 if(generate){
  const unavailable=Boolean(operation)||progress?.runnable===false;
  generate.toggleAttribute('data-unavailable',unavailable);
  generate.hidden=operation?.name==='generate';
  generate.disabled=busy||unavailable;
 }
 const operationLabel={generate:'Generating documentation',gate:'Processing stage review',export:'Exporting to Outline',
  approve:'Preparing backlog',authorize:'Publishing backlog',resume:'Resuming backlog',push:'Updating OpenProject',
  propose:'Drafting an artifact refresh',review:'Reading Outline revisions',
  refreshdocumentation:'Refreshing documentation',reviewdocumentationrefresh:'Reviewing documentation refresh'}[operation?.name];
 const currentStep=operation&&events.find(event=>Date.parse(event.at)>=operation.startedAt&&
  ['Planning artifact research','Searching public sources','Writing artifact draft','Reviewing artifact draft',
   'Revising artifact after review'].includes(event.action));
 const localLabel=dashboardWork?.projectId===current?.id?dashboardWork?.label:null;
 const executionUrl=operation?.executionUrl||(localLabel?dashboardWork.executionUrl:null);
 const activeLabel=publicationProgress?.label||currentStep?.action||operationLabel||localLabel||(operation?'Operation in progress':'');
 panel.querySelector('.dashboardProgressIcon').hidden=!activeLabel||Boolean(publicationProgress&&!operation);
 const activeRow=panel.querySelector('.dashboardCurrentActivity');
 const queueMarkup=(operation?.running?.length?'<div>In progress · '+esc(operation.running.map(activityArtifactLabel).join(', '))+'</div>':'')+
  (operation?.queued?.length?'<div>Queued · '+esc(operation.queued.map(activityArtifactLabel).join(', '))+'</div>':'');
 const activeArtifact=currentStep&&activityArtifact(currentStep);
 const activeMarkup=activeLabel?(publicationProgress&&!operation?'':progressIcon)+'<div class="dashboardActiveText"><div class="dashboardEventHeader"><strong>'+esc(activeLabel)+'</strong>'+
  (currentStep?activityTime(currentStep.at):'')+'</div>'+
  (currentStep?.subject?'<small>'+esc(activeArtifact?[activityArtifactLabel(activeArtifact),activitySubject(currentStep,activeArtifact)].filter(Boolean).join(' · '):currentStep.subject)+'</small>':'')+
  (publicationProgress?'<div role="status">Execution: '+esc(publicationProgress.status)+'</div><small>'+esc(publicationProgress.detail)+'</small>':'')+
  (queueMarkup?'<div class="dashboardQueue">'+queueMarkup+'</div>':'')+
  (executionUrl?'<div>'+link(executionUrl,'Open in n8n')+'</div>':'')+'</div>':'';
 activeRow.hidden=!activeMarkup;
 if(activeRow.dataset.markup!==activeMarkup){
  activeRow.dataset.markup=activeMarkup;
  activeRow.innerHTML=activeMarkup;
 }
 if(!progress)return;
 const {state,stage,status,waiting,runnable,failed,total,complete,unit}=progress;
 const stageIndex=progress.stageIndex??current?.content?.documentation?.stage;
 const stages=panel.querySelector('.documentationProgress');
 const stageInfo=documentationStages[stageIndex];
 stages.hidden=!stageInfo;
 if(stageInfo){
  const ready=stageIndex===3&&
   (status??current.content.documentation.status)==='approved';
  const label=ready?'Documentation Ready':
   'Stage '+((current.content.documentation.stageVersion===2?[0,1,4,2,3]:[0,1,2,3]).indexOf(stageIndex)+1)+' · '+stageInfo.label;
  stages.querySelector('.documentationProgressLabel').textContent=label;
  const order=current.content.documentation.stageVersion===2?[0,1,4,2,3]:[0,1,2,3];stages.querySelector('progress').max=order.length;stages.querySelector('progress').value=ready?order.length:order.indexOf(stageIndex);
 }
 const drafting=total&&complete<total?'Drafting artifact '+(complete+1)+' of '+total:'Drafting artifacts';
 const stageStatus={generating:drafting,in_review:'Ready for review',exporting:'Exporting to Outline',approved:'Approved'}[status];
 const phase=stageInfo?(stageStatus||states[state]):stage||states[state];
 const detail=activeLabel?null:waiting?(runnable?'Other artifacts are ready to draft':waiting+' artifact'+(waiting===1?'':'s')+' awaiting your answers'):failed?'An artifact needs attention':null;
 const bar=panel.querySelector('.dashboardStageProgress');
 const diagramTotal=publicationProgress?.total;
 bar.max=diagramTotal??(total||1);
 if(diagramTotal!==undefined)bar.value=publicationProgress.complete??0;
 else if(total||!activeLabel)bar.value=total?(complete??0):0;
 else bar.removeAttribute('value');
 panel.querySelector('.dashboardPhase').textContent=publicationProgress?.phase||phase||'Feature progress';
 const count=panel.querySelector('.dashboardCount');
 count.textContent=publicationProgress?publicationProgress.detail:[total&&unit&&unit!=='artifacts drafted'?(complete??0)+' of '+total+' '+(unit==='artifact'?'artifacts':unit):null,detail]
  .filter(Boolean).join(' · ');
 count.hidden=!count.textContent;
 const feed=panel.querySelector('ol');
 const latestId=String(events[0]?.id??JSON.stringify(events[0]??null))+'|'+(currentStep?.id??'');
 if(feed.dataset.latest===latestId)return;
 feed.dataset.latest=latestId;
 const row=(event,key)=>{
  const artifact=key==='web-search'?activityArtifact(event):key;
  const subject=activitySubject(event,artifact);
  return '<div class="dashboardEventHeader"><strong>'+esc(event.action)+'</strong>'+activityTime(event.at)+'</div>'+
   (subject?'<span>'+esc(subject)+'</span>':'')+
   (event.explanation?'<span class="diagnosticText">'+esc(event.explanation)+'</span>':'')+
   '<small>'+esc(key==='web-search'&&artifact?activityArtifactLabel(artifact):event.actor)+'</small>';
 };
 feed.innerHTML=groupActivity(events.filter(event=>event!==currentStep)).map(([key,entries])=>key?
  '<li class="dashboardActivityGroup"><h3>'+esc(activityArtifactLabel(key))+'</h3><ul>'+
  entries.map(event=>'<li>'+row(event,key)+'</li>').join('')+'</ul></li>':
  entries.map(event=>'<li>'+row(event)+'</li>').join('')).join('')||(!currentStep?'<li>No activity yet.</li>':'');
}
function startDashboardStream(p,onUpdate=renderDashboardActivity){
 dashboardConnection='';
}
function confirmWorkspaceAction(title,description,action,reasonRequired=false){
 return new Promise(resolve=>{
  const dialog=document.createElement('dialog');
  dialog.className='workspaceConfirm';
  dialog.setAttribute('aria-labelledby','workspaceConfirmHeading');
  dialog.innerHTML='<form method="dialog"><h2 id="workspaceConfirmHeading"></h2><p></p>'+
   (reasonRequired?'<label>Reason<textarea required maxlength="2000"></textarea></label>':'')+
   '<div><button type="button" autofocus>Cancel</button><button type="submit" value="accept"></button></div></form>';
  const form=dialog.querySelector('form'),reason=dialog.querySelector('textarea');
  dialog.querySelector('h2').textContent=title;
  dialog.querySelector('p').textContent=description;
  form.querySelector('button[type=submit]').textContent=action;
  form.querySelector('button[type=button]').onclick=()=>dialog.close();
  if(reason)reason.oninput=()=>reason.setCustomValidity(reason.value.trim()?'':'Enter a reason.');
  const dismiss=()=>dialog.close();
  window.addEventListener('hashchange',dismiss,{once:true});
  dialog.onclose=()=>{
   window.removeEventListener('hashchange',dismiss);
   dialog.remove();
   resolve(dialog.returnValue==='accept'?(reason?reason.value.trim():true):false);
  };
  document.body.append(dialog);
  dialog.showModal();
 });
}

function sidebar(directory){
 if(!current){
  renderProjectStop(false);
 }
 el('brand').textContent='Auto-PM (DEMO)';
 el('brand').title='Auto-PM (DEMO)';
 el('mobileWorkspaceTitle').textContent=session.title;
 for(const link of document.querySelectorAll('#railNavigation>a, #railSettings')){
  if(link.hash===(location.hash||(location.pathname==='/integrations'?'#settings':'#projects'))||location.hash.startsWith(link.hash+'/'))link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
 }
 const heading=el('railProjectName');
 const names=new Map();
 for(const p of directory||[])names.set(p.projectId,p.name);
 for(const p of list)if(p.projectId&&!names.has(p.projectId))names.set(p.projectId,p.projectName||'Project');
 const selected=current?.projectId||directory?.length===1&&directory[0].projectId||
  (names.has(heading.dataset.projectId)&&heading.dataset.projectId)||list.find(p=>!p.archived)?.projectId||names.keys().next().value;
 const projects=list.filter(p=>!selected||p.projectId===selected);
 heading.dataset.projectId=selected||'';
 if(selected)heading.href='#projects/'+encodeURIComponent(selected);
 else heading.removeAttribute('href');
 heading.title=names.get(selected)||current?.projectName||'Features';
 heading.querySelector('span').textContent=heading.title;
 const switcher=document.querySelector('.featureSwitch');
 function showFeatures(archived){
  for(const button of switcher.children){
   const target=el(button.getAttribute('aria-controls'));
   const visible=(target.id==='archivedProjects')===archived;
   target.parentElement.hidden=!visible;
   button.setAttribute('aria-pressed',String(visible));
  }
 }
 switcher.firstElementChild.onclick=()=>showFeatures(false);
 switcher.lastElementChild.onclick=()=>showFeatures(true);
 const context=(selected||'')+'/'+(current?.id||'');
 if(switcher.dataset.context!==context){
  switcher.dataset.context=context;
  showFeatures(Boolean(projects.find(p=>p.id===current?.id)?.archived||
   (projects.length&&projects.every(p=>p.archived))));
 }
 const parentArchived=directory?.some(p=>p.projectId===selected&&p.archivedAt);
 for(const archived of [false,true]){
  const group=el(archived?'archivedProjects':'activeProjects');
  const grouped=projects.filter(p=>Boolean(p.archived)===archived);
  el(archived?'archivedProjectCount':'activeProjectCount').textContent=grouped.length;
  group.innerHTML=grouped.map(p=>{
   const displayName=p.projectName?p.projectName+' / '+p.name:p.name;
   const prefix=names.get(p.projectId);
   const suffix=prefix&&p.name.startsWith(prefix)?p.name.slice(prefix.length).match(/^\s*(?:[-–—:|\/])\s*(.+)$/u):null;
   const caption='<span class="project-name">'+esc(suffix?.[1]||p.name)+'</span>';
   const label=(archived?'Unarchive ':'Archive ')+displayName;
   const symbol=archived?'<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h2"/><path d="M20 8v11a2 2 0 0 1-2 2h-2"/><path d="m9 15 3-3 3 3"/><path d="M12 12v9"/>':'<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>';
   return '<div class="projectMenuRow project-row"><a class="project-open-btn '+(p.id===current?.id?'selected':'')+'" '+(p.id===current?.id?'aria-current="page" ':'')+'title="'+esc(displayName)+'" href="'+dest(p)+'">'+caption+'</a>'+(parentArchived?'':'<button type="button" class="row-action-btn" data-project="'+esc(p.id)+'" aria-label="'+esc(label)+'" title="'+esc(label)+'">'+icon(symbol)+'</button>')+'</div>';
  }).join('')||'<small class="empty-state">No '+(archived?'archived':'active')+' features.</small>';
  group.querySelectorAll('[data-project]').forEach(button=>button.onclick=()=>work(archived?'Unarchiving feature.':'Archiving feature.',async()=>{
   const id=button.dataset.project;
   const p=await api('features/'+id);
   if(!archived&&!await confirmWorkspaceAction('Archive '+p.name+'?', 'This feature will move to Archived. You can restore it from the sidebar.', 'Archive feature'))return;
   await api('features/'+id+'/'+(archived?'unarchive':'archive'),{version:p.version});
   if(!archived&&id===current?.id)showFeatures(true);
   await route();
  }));
 }
 el('sections').innerHTML=current&&(!isIntake(current)||screen==='Work Packages'||(screen==='Execution'&&hasBootstrapRun(current)))?tabs.map(s=>'<a class="tab '+(s===screen?'active':'')+'" href="'+dest(current,s)+(s==='Chat'&&current.state==='documentation'?'/conversation':'')+'">'+esc(s)+'</a>').join(''):
  (current?.planningSetup||current?.bootstrapEnabled?'<a class="tab" href="'+dest(current,'Work Packages')+'">Work Packages</a>':'')+(hasBootstrapRun(current)?'<a class="tab" href="'+dest(current,'Execution')+'">Execution</a>':'');
 document.querySelector('[data-feature-changes]')?.remove();
 if(current?.id&&(session.managed||session.nativeAuthentication)&&!current.archived)changeButton(current);
 globalThis.AutoPMDesign?.featureNavigation(el('sections'));
 el('account').textContent=session.login||'Local operator';
 el('account').title=el('account').textContent;
 el('railSettings').title=el('account').textContent+' settings';
 el('railSettings').setAttribute('aria-label',el('account').textContent+' settings');
}
function planningLabel(value){
 return String(value??'').replaceAll('_',' ').replace(/\b[a-z]/g,letter=>letter.toUpperCase()).replace(/\bpm\b/gi,'PM');
}


function epicPlanningChat(clarification,needsDetails,planLink,intakeLink,editable){
 const questions=clarification?.questions||[];
 const message=(speaker,text)=>'<div class="wpChatTurn" data-speaker="'+speaker+'"><strong>'+speaker+'</strong><div>'+esc(text)+'</div></div>';
 const history=(clarification?.answers||[]).map(({question,answer})=>message('Planning assistant',question)+message('You',answer)).join('');
 const provisional=clarification?.assumptions||[];
 const assumptions=(clarification?.assumptionHistory||provisional).map(entry=>
  message(provisional.some(current=>current.question===entry.question&&current.answer===entry.answer&&current.at===entry.at)?
   'Draft assumption':'Superseded assumption',entry.question+'\n'+entry.answer)).join('');
 const status=!editable?'This conversation is saved with the Epic.':needsDetails?
  (questions.length?'I need your input before I can finish the development plan.\n\n'+
   questions.map((question,index)=>(index+1)+'. '+question).join('\n')+
   (questions.length>1?'\n\nYour reply goes to the first question.':''):
   'I need to check the approved source for missing information and decisions. Share any context you already have, or select Use approved source to see what I need from you.'):
  (clarification?.review?'You confirmed this development plan. The Epic is ready to deliver to OpenProject.':
   'The development plan is ready. Review its scope and any provisional assumptions before delivering to OpenProject.');
 const consent=editable&&questions.length?'<details class="wpConsent"><summary>Continue with model assumptions</summary>'+
  '<p>The model can suggest provisional answers for the unanswered questions in this round. Your typed reply, if any, is sent with this request.</p>'+
  '<ul>'+questions.map(question=>'<li>'+esc(question)+'</li>').join('')+'</ul>'+
  '<label><input type="checkbox" name="consent"> I authorize model assumptions for the unanswered questions above.</label>'+
  '<button type="submit" value="assume" disabled>Draft with assumptions</button></details>':'';
 const correction=editable&&provisional.length?'<details class="wpConsent"><summary>Correct a draft assumption</summary>'+
  '<label>Question<select name="correctionQuestion">'+provisional.map(({question})=>
   '<option value="'+esc(question)+'">'+esc(question)+'</option>').join('')+'</select></label>'+
  '<label>Confirmed answer<textarea name="correctionAnswer" rows="2" maxlength="4000"></textarea></label>'+
  '<button type="submit" value="correct">Send correction</button></details>':'';
 return '<div class="wpEpicChat"><h4 tabindex="-1">Epic planning chat</h4>'+
  '<form data-epic-clarification><div class="wpChatLog" tabindex="0" aria-label="Epic conversation">'+history+
  (clarification?.outlineDetails?message('Outline answers',clarification.outlineDetails):'')+
  assumptions+message('Planning assistant',status)+'</div>'+
  (!needsDetails&&planLink?'<p>'+planLink+'</p>':'')+
  (editable?'<div class="wpFormFooter">'+(needsDetails&&!questions.length?'<button type="submit" value="start">Use approved source</button>':
   !needsDetails&&!clarification?.review?'<button class="primary" value="confirm">Confirm plan review</button>':'')+'</div>':'')+
  (editable&&questions.length&&intakeLink?'<details class="wpOutlineHelp"><summary>Answer in Outline instead</summary><div>'+intakeLink+
  '<p>Write your answers under <strong>Epic clarification answers</strong>, save the page, then check for updates here.</p>'+
  '<button type="submit" value="outline">Check Outline answers</button></div></details>':'')+consent+correction+
  (editable?'<div class="wpChatDock"><div class="chatBar"><p data-clarification-status role="status"></p><div class="composeRow">'+
   '<button type="submit" value="reset" aria-label="Reset Epic chat" title="Reset Epic chat">'+
   icon('<path d="M4 11a8 8 0 1 1 2 6M4 4v7h7"/>')+'</button>'+
   '<textarea name="reply" rows="1" maxlength="4000" aria-label="Message planning assistant" placeholder="Message the planning assistant…"></textarea>'+
   '<button class="sendChat" type="submit" value="reply" aria-label="Send message" title="Send message">'+
   icon('<path d="M12 19V5m-6 6 6-6 6 6"/>')+'</button></div></div></div>':'')+
  '</form></div>';
}
function epicReviewToolbar(disabled=false,structure=false,approveStories=false){
 const disabledAttr=disabled?' disabled':'';
 return '<div class="wpReviewHeader" role="group" aria-label="Epic review actions">'+
  '<button type="button" id="epicReviewAction" class="primary"'+(approveStories?' data-approve-all-stories'+(!session?.login?' disabled':''):disabledAttr)+'>'+(approveStories?'Approve all Stories':'Generate Epic Proposal')+'</button>'+
  '<button type="button" id="regenerateEpics"'+disabledAttr+'>Regenerate Epics</button>'+
  (structure?'<button type="button" id="reviewEpicPlan" aria-haspopup="dialog" aria-controls="wpEpicPlanDrawer" disabled>Review Epic Plan</button>':'')+'</div>';
}
function epicQueueMarkup({id,searchId,searchLabel,filters,rows='',placeholder=false,heading='',count=0}){
 return '<div class="wpQueue" id="'+id+'">'+(heading?'<header class="wpQueueHeading"><h3>'+esc(heading)+
  '</h3><span data-epic-count aria-live="polite">'+count+' total</span></header>':'')+'<label>'+(placeholder?'':searchLabel)+'<input type="search" id="'+searchId+'"'+
  (placeholder?' aria-label="'+searchLabel+'" placeholder="'+searchLabel+'"':'')+'></label>'+
  '<div id="wpEpicFilter" role="group" aria-label="Filter by status">'+
  filters.map(([value,label])=>'<button type="button" data-filter="'+value+'">'+label+'</button>').join('')+
  '</div><div id="wpQueueRows">'+rows+'</div></div>';
}
function epicItemNavigation(label){
 return '<div class="wpItemNav" id="wpItemNav" role="group" aria-label="'+label+'" hidden>'+
  '<button type="button" id="wpPrev">← Previous</button><button type="button" id="wpNext">Next →</button></div>';
}
function epicStructureBadge(group,epic){
 if(epic)return ['success','Approved','closed'];
 if(group.operation==='NEEDS_REVIEW')return ['amber','Needs Review','blocked'];
 return ['blue','Proposed','action'];
}
function epicStructureBlocked({groups,conflicts,reviews}){
 return conflicts.length>0||reviews.length>0||groups.some(group=>group.operation==='NEEDS_REVIEW');
}
function epicMergeNeedsDecision(pair){
 return !pair.decision&&pair.blocking!==false&&['EQUIVALENT','SUBSET'].includes(pair.relationship);
}
function epicStructureMarkup(structure,approvedEpics=[],sourceLabel=()=> 'Source document',runStats=structure.incremental){
 const {registry,groups,requirements,comparisons,merges,unmapped,conflicts,reviews,decisionHistory=[]}=structure;
 const requirementRows=new Map(requirements.map(item=>[item.key,item]));
 const names=new Map([...registry,...groups,...comparisons.flatMap(pair=>[pair.left,pair.right])].map(item=>[item.key,item.title]));
 const requirementList=(keys,expanded=false)=>keys.length?'<ul>'+keys.map(key=>{
  const item=requirementRows.get(key), evidence=item?.evidence??[];
  return '<li>'+esc(item?.text??key)+(evidence.length?'<details'+(expanded?' open':'')+'><summary>Source evidence ('+evidence.length+')</summary>'+
   evidence.map(ref=>{
    if(!expanded)return '<p>'+esc(ref.text)+' <small>'+esc(ref.sourceId)+' · line '+esc(ref.line)+'</small></p>';
    const location=[sourceLabel(ref.sourceId),ref.section,ref.line!=null?'Line '+ref.line:''].filter(Boolean).join(' · ');
    return '<blockquote>'+esc(ref.text)+'<footer>'+esc(location)+'</footer></blockquote>';
   }).join('')+'</details>':'')+'</li>';
 }).join('')+'</ul>':expanded?'<p>No requirements or source evidence are recorded for this Epic.</p>':'<p>None</p>';
 const groupLabel={CREATE:'Proposed new Epic',REUSE:'Reuse existing Epic',UPDATE:'Update existing Epic',NEEDS_REVIEW:'Needs review'};
 const hasConflicts=epicStructureBlocked(structure);
 const feedbackRequired=false;
 const pendingMerges=comparisons.filter(epicMergeNeedsDecision);
 const belongsToPendingMerge=item=>item.keys?.length===2&&pendingMerges.some(pair=>
  item.keys.includes(pair.leftKey)&&item.keys.includes(pair.rightKey));
 const findings=[...conflicts.filter(item=>item.kind!=='SOURCE_COVERAGE'),...reviews].filter(item=>!belongsToPendingMerge(item));
 const flaggedRequirements=new Set(findings.map(item=>item.requirementKey));
 for(const item of unmapped){
  if(!flaggedRequirements.has(item.key))findings.push({requirementKey:item.key,reason:item.reason??'No Epic owns this requirement.'});
 }
 for(const group of groups.filter(group=>group.operation==='NEEDS_REVIEW')){
  if(!findings.some(item=>item.keys?.includes(group.key)||item.epicKey===group.key))
   findings.push({epicKey:group.key,reason:'This Epic needs a clearer delivery scope.'});
 }
 const issues=[];
 const issueKey=values=>{let key=2166136261;for(const char of JSON.stringify(values))key=Math.imul(key^char.charCodeAt(0),16777619);return 'finding-'+(key>>>0).toString(16);};
 const categories={ownership:'Ownership',scope:'Scope',coverage:'Source gaps'};
 const guidance={ownership:'Identify the Epic responsible for this requirement in Documentation.',scope:'Clarify the outcome and boundaries of the affected Epics.',coverage:'Check whether the excerpt describes a requirement and clarify it in Documentation.'};
 for(const item of findings){
  const req=requirementRows.get(item.requirementKey);
  issues.push({findingId:item.findingId??issueKey([item.kind??'SCOPE',item.requirementKey??null,item.epicKey??null,[...(item.keys??[])].sort()]),category:item.requirementKey?'ownership':'scope',summary:item.reason||(item.requirementKey?'Requirement ownership is unresolved.':'Epic scope needs clarification.'),
   epics:[...new Set([item.epicKey,...(item.keys??[]),...(Array.isArray(item.candidates)?item.candidates:[])].map(key=>names.get(key)).filter(Boolean))].join(' / '),requirement:req?.text,evidence:req?.evidence??[],blocking:conflicts.includes(item)||reviews.includes(item)||groups.some(g=>g.key===item.epicKey&&g.operation==='NEEDS_REVIEW')});
 }
 const coverageConflict=conflicts.some(item=>item.kind==='SOURCE_COVERAGE');
 const missing=new Map((structure.coverageSummary?.missingExplicit??[]).map(ref=>[JSON.stringify([ref.sourceId,ref.line,ref.excerpt]),ref]));
 for(const ref of missing.values())issues.push({findingId:ref.findingId??issueKey(['SOURCE_COVERAGE',ref.sourceId,ref.sectionId,ref.line,ref.kind]),category:'coverage',summary:'Check source coverage in '+sourceLabel(ref.sourceId)+(ref.line!=null?' · line '+ref.line:''),
  evidence:[{...ref,text:ref.excerpt}],blocking:coverageConflict});
 if(coverageConflict&&!missing.size)issues.push({category:'coverage',summary:'Source requirements need review.',evidence:[],blocking:true});
 if(structure.preparationRequired)issues.length=0;
 const issueCard=item=>{
  const evidence=item.evidence.map(ref=>{
   const location=[sourceLabel(ref.sourceId),ref.section,ref.line!=null?'line '+ref.line:''].filter(Boolean).join(' · ');
   return '<blockquote><cite>'+esc(location)+'</cite><span>'+esc(ref.text)+'</span></blockquote>';
  }).join('');
  return '<details class="reviewIssue" data-finding-id="'+esc(item.findingId??'SOURCE_COVERAGE')+'" data-category="'+item.category+'"><summary><span><strong>'+esc(item.summary)+'</strong>'+
   '</span></summary><div class="reviewIssueBody">'+
   (item.epics&&item.evidence.some(ref=>ref.sourceId)?'<p><b>Affected Epics</b>'+esc(item.epics)+'</p>':'')+
   (item.requirement?'<p class="issueRequirement"><b>Requirement</b>'+esc(item.requirement)+'</p>':'')+
   '<p class="issueNext"><b>Next step</b>'+guidance[item.category]+'</p>'+
   (evidence?'<details class="issueEvidence"><summary>Source evidence ('+item.evidence.length+')</summary>'+evidence+'</details>':'')+
   '<label class="issueFeedback">'+(feedbackRequired?'Feedback for this issue':'Feedback (optional)')+'<textarea data-issue-feedback maxlength="1000" rows="2">'+
   '</textarea></label><span hidden data-issue-input>'+esc([item.summary,item.epics,item.requirement].filter(Boolean).join(' · ').slice(0,2000))+'</span>'+
   '</div></details>';
 };
 const reviewIssues=issues.length?(feedbackRequired?
  '<p class="wpReviewGuidance">The draft has already been prepared. Add feedback to the issues you want to address, or update their source documentation.</p>':'')+'<div class="reviewListTools">'+
  '<select id="wpIssueFilter" aria-label="Filter issues"><option value="all">All issues</option>'+Object.entries(categories).map(([key,label])=>{
   const count=issues.filter(item=>item.category===key).length;
   return count?'<option value="'+key+'">'+label+' ('+count+')</option>':'';
  }).join('')+'</select></div>'+[true,false].map(blocking=>{
   const items=issues.filter(item=>item.blocking===blocking);
   const documents=new Map();
   for(const item of items){
    const source=item.evidence.find(ref=>ref.sourceId);
    const label=(source&&sourceLabel(source.sourceId))||item.epics||'No linked document';
    if(!documents.has(label))documents.set(label,[]);
    documents.get(label).push(item);
   }
   const sections=[...documents].sort(([a],[b])=>a.localeCompare(b)).map(([label,rows])=>
    '<details class="reviewIssueGroup"><summary>'+esc(label)+' <span data-visible-count>'+rows.length+'</span></summary>'+
    rows.map(issueCard).join('')+'</details>').join('');
   return items.length?'<section data-issue-group><h4>'+(blocking?'Blocking approval':'Non-blocking warnings')+'</h4>'+sections+'</section>':'';
  }).join(''):'<div class="wpReviewGuidance"><h3>No issues found</h3></div>';
 const relationshipLabel={EQUIVALENT:'Same scope',SUBSET:'One Epic fits inside the other',PARTIAL_OVERLAP:'Some shared scope',NEEDS_REVIEW:'Scope unclear'};
 const decisionLabel={ACCEPT:'Merge approved',REJECT:'Keep separate'};
 const renderComparison=(pair,index)=>{
  const needsDecision=epicMergeNeedsDecision(pair);
  const survivor=pair.survivor===pair.left.key?pair.left.title:pair.right.title;
  const proposedMerge=merges.some(item=>item.scopeHash===pair.scopeHash&&item.leftKey===pair.leftKey&&item.rightKey===pair.rightKey);
  return '<div class="wpMergeCard">'+
   '<span class="wpReviewRelationship">'+esc(relationshipLabel[pair.relationship]??pair.relationship.replaceAll('_',' ').toLowerCase())+'</span>'+
   '<div class="reviewPair"><strong>'+esc(pair.left.title)+'</strong><small>vs.</small><strong>'+esc(pair.right.title)+'</strong></div>'+
   (pair.reason?'<p><b>Why this was flagged</b><br>'+esc(pair.reason)+'</p>':'')+
   (needsDecision||proposedMerge?'<p class="wpMergeRecommendation">If merged, keep <strong>'+esc(survivor)+'</strong>.</p>':'')+
   '<details class="wpMergeEvidence"><summary>Compare scope and requirements</summary>'+
   '<h4>'+esc(pair.left.title)+'</h4><p>'+esc(pair.left.outcome)+'</p>'+
   '<h4>'+esc(pair.right.title)+'</h4><p>'+esc(pair.right.outcome)+'</p>'+
   '<details><summary>Shared requirements</summary>'+requirementList(pair.shared??[])+'</details>'+
   '<details><summary>Only in '+esc(pair.left.title)+'</summary>'+requirementList(pair.leftOnly??[])+'</details>'+
   '<details><summary>Only in '+esc(pair.right.title)+'</summary>'+requirementList(pair.rightOnly??[])+'</details></details>'+
   (pair.decision?'<p class="wpMergeRecorded"><strong>'+esc(decisionLabel[pair.decision.value]??pair.decision.value)+'</strong> · '+
    esc(pair.decision.reason)+(pair.decision.author?' · '+esc(pair.decision.author):'')+'</p>':'')+
   (needsDecision?'<div class="wpMergeActions"><label>Decision reason (required)<textarea id="epicPairReason'+index+
    '" rows="2" maxlength="2000" placeholder="Add a short reason"></textarea></label>'+
    '<p data-merge-feedback role="status"></p><div class="wpControlRow">'+
    '<button type="button" class="primary" data-pair="'+index+'" disabled data-epic-decision="ACCEPT">Merge Epics &amp; Regenerate</button>'+
    '<button type="button" data-pair="'+index+'" disabled data-epic-decision="REJECT">Keep Separate &amp; Regenerate</button></div></div>':'')+'</div>';
 };
 const comparisonCards=comparisons.map((pair,index)=>({pending:epicMergeNeedsDecision(pair),card:renderComparison(pair,index)}));
 const otherComparisons=comparisonCards.filter(item=>!item.pending);
 const decisions=comparisonCards.filter(item=>item.pending);
 const reviewHistory=(otherComparisons.length?'<details class="wpReviewDisclosure"><summary>Other comparisons <span>'+otherComparisons.length+
   '</span></summary>'+otherComparisons.map(item=>item.card).join('')+'</details>':'')+
  (registry.length?'<details class="wpReviewDisclosure"><summary>Existing OpenProject Epics</summary><ul class="wpReviewFindings">'+
   registry.map(epic=>'<li>'+esc(epic.title)+' · #'+esc(epic.trackerId)+'</li>').join('')+'</ul></details>':'')+
  (decisionHistory.length?'<details class="wpReviewDisclosure"><summary>Recorded decisions <span>'+decisionHistory.length+'</span></summary>'+
   '<ul class="wpReviewFindings">'+decisionHistory.map(item=>'<li><strong>'+esc(names.get(item.leftKey)??'Epic')+' / '+
    esc(names.get(item.rightKey)??'Epic')+'</strong><p>'+esc(decisionLabel[item.decision]??item.decision)+(item.status==='NEEDS_RE_REVIEW'?' · Needs re-review':'')+' · '+esc(item.reason)+
    (item.author?' · '+esc(item.author):'')+'</p></li>').join('')+'</ul></details>':'');
 const mergeReview=(decisions.length?
  '<div class="wpMergeStepper"><h3 id="wpMergeStep" aria-live="polite">Decision 1 of '+decisions.length+'</h3>'+
  (decisions.length>1?'<div><button type="button" id="wpMergeBack" disabled>Back</button>'+
   '<button type="button" id="wpMergeSkip">Next</button></div>':'')+'</div>'+
  decisions.map((item,index)=>'<div data-merge-step'+(index?' hidden':'')+'>'+item.card+'</div>').join(''):
  '<div class="wpReviewGuidance"><h3>No merge decisions to make</h3></div>');
 const entries=epicStructureEntries(groups,approvedEpics);
 const epicRows=entries.map(({group,epic},index)=>{
  const title=group.title;
  const [tone,label]=epicStructureBadge(group,epic);
  const toggle=epic?'<button type="button" class="wpStoryToggle" aria-expanded="false" aria-controls="wpEpicStories'+index+
   '" aria-label="'+esc('Show stories for '+title)+'" data-show-stories><span class="wpStoryChevron" aria-hidden="true"></span></button>':'<span class="wpStoryToggleSpace"></span>';
  return '<div class="wpStructureEpicItem" data-structure-entry="'+index+'"><div class="wpStructureEpicRow">'+toggle+
   '<button type="button" class="wpStructureEpic" aria-pressed="false" data-select-epic><span class="wpEpicListMeta"><span class="wpListNumber">Epic '+String(index+1).padStart(2,'0')+'</span>'+
   '<small class="wpEpicListStatus" data-tone="'+tone+'">'+label+'</small></span><strong>'+esc(title)+'</strong></button></div>'+
   (epic?'<div id="wpEpicStories'+index+'" class="wpStructureStoryList" data-structure-stories hidden></div>':'')+'</div>';
 }).join('');
 const panels=entries.map(({group,epic},index)=>{
  const trackerId=epic?.trackerWorkPackageId??group.trackerId;
  const [tone,label]=epicStructureBadge(group,epic);
  const sourceId='wpEpicSource'+index;
  return '<article data-structure-epic="'+index+'" hidden><header class="epicRowHeading"><div>'+
   '<div class="wpEpicTitle"><h3>'+esc(group.title)+'</h3><span class="epicState" data-tone="'+tone+'">'+label+'</span></div>'+
   '<p>'+esc(epic?'Approved Epic':groupLabel[group.operation])+(trackerId?' · OpenProject #'+esc(trackerId):'')+
   '<span data-item-position role="status"></span></p></div><div class="wpReviewHeader">'+
   (epic?'<button type="button" data-approve-epic-stories disabled>Approve Stories in this Epic</button>':'')+
   '<button type="button" data-open-epic-source aria-haspopup="dialog" aria-controls="'+sourceId+'">Source</button>'+
   '<div class="wpReviewNavigation"></div></div></header>'+
   '<dialog id="'+sourceId+'" class="wpDrawer wpEpicEvidence wpEpicSourceDrawer" aria-labelledby="'+sourceId+'Title" data-epic-source>'+
   '<header class="wpEvidenceHeader"><h2 id="'+sourceId+'Title">Requirements and source evidence</h2>'+
   '<form method="dialog"><button type="submit" autofocus>Close</button></form></header>'+
   '<h3>'+esc(group.title)+'</h3>'+requirementList(group.requirementKeys??[],true)+'</dialog>'+
   (group.outcome?'<div class="wpInspectorSection"><p>'+esc(group.outcome)+'</p>'+
    (group.domain?'<p>Domain '+esc(group.domain)+'</p>':'')+
    (group.inScope?'<p>In scope '+esc(group.inScope)+'</p>':'')+
    (group.outOfScope?'<p>Out of scope '+esc(group.outOfScope)+'</p>':'')+
    (group.dependencies?.length?'<p>Depends on '+group.dependencies.map(key=>esc(names.get(key)??key)).join(', ')+'</p>':'')+
    (group.sizeWarning?'<p>'+esc(group.sizeWarning.count)+' stories. '+esc(group.sizeWarning.message)+'</p>':'')+
    (group.operation==='CREATE'?'<p>Why create: '+esc(group.creationReason)+'</p>':'')+
    '</div>':'')+
   (epic?'<div class="wpInspectorSection" data-story-epic="'+esc(epic.id)+'"><h4>User stories</h4><div aria-live="polite"></div></div>':
    '<div class="wpInspectorSection wpStoryUnavailable"><h4>User stories</h4><p>Available after Epic approval and OpenProject delivery.</p></div>')+'</article>';
 }).join('');
 return '<dialog id="wpEpicPlanDrawer" class="wpDrawer wpEpicPlanDrawer" aria-labelledby="wpEpicPlanTitle">'+
  '<div id="wpReviewGrip" role="separator" tabindex="0" aria-label="Resize Review Epic Plan" aria-orientation="vertical" aria-controls="wpEpicPlanDrawer" aria-valuemin="360" aria-valuemax="1200" aria-valuenow="540" title="Drag or use the arrow keys to resize"></div>'+
  '<div class="wpEpicReviewTop"><header class="wpEvidenceHeader"><div><h2 id="wpEpicPlanTitle">Review Epic Plan</h2>'+
  '<span id="reviewGateTitle" class="reviewState '+(hasConflicts||pendingMerges.length||!groups.length?'blocked':'ready')+'">'+
  (hasConflicts||pendingMerges.length?'Approval blocked':groups.length?'Ready to approve':'No Epics to approve')+'</span></div>'+
  '<form method="dialog"><button aria-label="Close drawer" autofocus>×</button></form></header>'+
  '<div class="wpEpicReviewTabs" role="group" aria-label="Review sections">'+
  '<button id="wpMergeTab" aria-controls="wpEpicMerges">Merge Decisions <span>'+pendingMerges.length+'</span></button>'+
  '<button id="wpIssuesTab" aria-controls="wpEpicIssues">Issues <span>'+issues.length+'</span></button></div></div>'+
  '<p id="wpEpicPlanReviewStatus" role="status">'+(runStats?esc(runStats.reused+' reused · '+runStats.checked+' of '+runStats.changedCount+' changed requirements checked · '+runStats.modelCalls+' model calls. '):'')+(structure.attemptState?esc(structure.attemptState.diff.resolved.length+' resolved · '+structure.attemptState.diff.unchanged.length+' unchanged · '+structure.attemptState.diff.new.length+' new findings'+(structure.attemptState.noProgress?' · Automatic retry stopped. Update source documentation or provide feedback for the listed issues.':'')):'')+'</p>'+
  '<div id="wpEpicMerges" role="region" aria-labelledby="wpMergeTab">'+mergeReview+
  '<details class="wpReviewDisclosure wpReviewReference"><summary>History &amp; reference</summary>'+
  (reviewHistory||'<p>No reference items yet.</p>')+'</details></div>'+
  '<div id="wpEpicIssues" role="region" aria-labelledby="wpIssuesTab" hidden>'+reviewIssues+'</div>'+
  '<footer id="wpReviewFooter" hidden><button id="reviewOpenDocumentation">Open Documentation ↗</button>'+
  (issues.length?'<button class="primary" id="reviewAutoResolve"'+(feedbackRequired?' disabled':'')+'>'+(feedbackRequired?'Apply Feedback':'Auto-Resolve Assumptions')+'</button>':'')+'</footer></dialog>'+
  '<dialog id="wpEpicDeliveryDialog" class="wpEpicDeliveryDialog" aria-labelledby="wpEpicDeliveryTitle">'+
  '<header class="wpEvidenceHeader"><h2 id="wpEpicDeliveryTitle">OpenProject delivery</h2>'+
  '<form method="dialog"><button type="submit" autofocus>Close</button></form></header>'+
  '<p id="epicStructureStatus" role="status"></p><div id="wpDeliveryPreview"></div>'+
  '<div class="wpControlRow"><button type="button" class="primary" id="dryRunEpicStructure">Preview delivery</button>'+
  '<button type="button" class="primary" id="applyEpicStructure" hidden>Send to OpenProject</button></div></dialog>'+
  epicQueueMarkup({id:'wpStructureQueue',searchId:'wpStructureSearch',searchLabel:'Search Epics',placeholder:true,heading:'Epics',count:entries.length,
   filters:[['all','All'],['action','Needs Decision'],['blocked','Needs Review'],['closed','Approved']],
   rows:epicRows+'<p id="wpStructureNoMatches" class="stepWait" hidden>No matching Epics.</p>'})+
  '<div class="wpInspector">'+epicItemNavigation('Navigate Epics')+panels+
  '<p id="wpStructureNoSelection" class="stepWait" hidden>Select an Epic to review.</p></div>';
}

function epicStructureEntries(groups,approvedEpics){
 const represented=new Set();
 const entries=groups.map(group=>{
  const epic=approvedEpics.find(row=>row.id===group.epicId||row.developmentPlanSource===group.key||
   (!row.developmentPlanSource&&group.trackerId!=null&&String(row.trackerWorkPackageId)===String(group.trackerId)));
  if(epic)represented.add(epic.id);
  return {group,epic,key:group.key};
 });
 for(const epic of approvedEpics){
  if(!represented.has(epic.id))entries.push({group:{title:epic.title||epic.key},epic,key:epic.id});
 }
 return entries;
}

function bindEpicStructureView(project,output,entries){
 const rows=[...output.querySelectorAll('[data-structure-entry]')];
 const panels=[...output.querySelectorAll('[data-structure-epic]')];
 const search=output.querySelector('#wpStructureSearch');
 const itemNav=output.querySelector('#wpItemNav');
 const previous=output.querySelector('#wpPrev'),next=output.querySelector('#wpNext');
 const filters=output.querySelectorAll('#wpEpicFilter button');
 let selected=planningSession(project,'structure-epic'),activeFilter='all';
 let visible=[];
 function ensurePlan(index){
  const epic=entries[index].epic;
  const section=panels[index].querySelector('[data-story-epic]');
  if(!section||section.dataset.loaded)return;
  section.dataset.loaded='true';
  const list=rows[index].querySelector('[data-structure-stories]');
  list.innerHTML='<p role="status">Loading stories…</p>';
  const root=section.lastElementChild;
  renderStoryPlanReview(project,epic,root,(plan,error)=>{
   if(error){list.textContent='Could not load stories. Retry in the Epic details.';return;}
   if(!plan?.items.length){list.textContent='No stories drafted';return;}
   list.innerHTML=plan.items.map((item,storyIndex)=>'<button type="button" data-select-story="'+esc(item.key)+'"><span class="wpListNumber">US '+String(storyIndex+1).padStart(2,'0')+'</span><span>'+esc(item.title)+'</span>'+'</button>').join('');
   for(const story of list.querySelectorAll('[data-select-story]'))story.onclick=()=>{
    select(index);
    const row=[...root.querySelectorAll('[data-story-key]')].find(item=>item.dataset.storyKey===story.dataset.selectStory);
    if(!row)return;
    const state=root.querySelector('[data-plan-control=wpStoryState]');
    const filter=root.querySelector('[data-plan-control=wpStorySearch]');
    if(state&&filter){state.value='';filter.value='';filter.dispatchEvent(new Event('input'));}
    row.querySelector('details').open=true;
    row.scrollIntoView({block:'nearest'});
    row.querySelector('summary').focus({preventScroll:true});
   };
  });
 }
 function select(index){
  if(index>=0){
   selected=entries[index].key;
   planningSession(project,'structure-epic',selected);
   ensurePlan(index);
  }
  rows.forEach((entry,i)=>{
   entry.querySelector('[data-select-epic]').setAttribute('aria-pressed',String(i===index));
   panels[i].hidden=i!==index;
  });
  output.querySelector('#wpStructureNoSelection').hidden=index>=0;
  itemNav.hidden=index<0;
  const position=visible.indexOf(index);
  if(position>=0){
   const navigation=panels[index].querySelector('.wpReviewNavigation');
   if(itemNav.parentElement!==navigation)navigation.append(itemNav);
   panels[index].querySelector('[data-item-position]').textContent=' · Item '+(position+1)+' of '+visible.length;
  }
  for(const [button,offset] of [[previous,-1],[next,1]]){
   const target=position<0?undefined:visible[position+offset];
   button.disabled=target===undefined;
   button.onclick=()=>{if(target!==undefined)select(target);};
  }
 }
 for(const [index,row] of rows.entries()){
  row.querySelector('[data-select-epic]').onclick=()=>select(index);
  const source=panels[index].querySelector('[data-epic-source]');
  panels[index].querySelector('[data-open-epic-source]').onclick=()=>source.showModal();
  const toggle=row.querySelector('[data-show-stories]');
  if(!toggle)continue;
  const epic=entries[index].epic,list=row.querySelector('[data-structure-stories]');
  const setExpanded=open=>{
   toggle.setAttribute('aria-expanded',String(open));
   toggle.setAttribute('aria-label',(open?'Hide stories for ':'Show stories for ')+entries[index].group.title);
   list.hidden=!open;
   if(open)ensurePlan(index);
  };
  setExpanded(planningSession(project,'stories:'+epic.id)===true);
  toggle.onclick=()=>{
   const open=list.hidden;
   planningSession(project,'stories:'+epic.id,open);
   setExpanded(open);
  };
 }
 function filter(){
  const query=search.value.trim().toLowerCase();
  visible=[];
  for(const [index,row] of rows.entries()){
   const {group,epic}=entries[index];
   const [, , category]=epicStructureBadge(group,epic);
   row.hidden=(activeFilter!=='all'&&activeFilter!==category)||!group.title.toLowerCase().includes(query);
   if(!row.hidden)visible.push(index);
  }
  for(const button of filters)button.setAttribute('aria-pressed',String(button.dataset.filter===activeFilter));
  const match=visible.find(index=>entries[index].key===selected);
  output.querySelector('#wpStructureNoMatches').hidden=visible.length>0;
  const count=output.querySelector('[data-epic-count]');
  if(count)count.textContent=visible.length===entries.length?entries.length+' total':visible.length+' of '+entries.length;
  select(match??visible[0]??-1);
 }
 for(const button of filters)button.onclick=()=>{
  activeFilter=button.dataset.filter;
  filter();
 };
 search.oninput=filter;
 filter();
}

function planningSession(project,name,value){
 const key='autopm.planning.'+JSON.stringify([session?.login,project.id,project.publicationEpoch,name]);
 try{
  if(value===undefined)return JSON.parse(sessionStorage.getItem(key));
  if(value===null)sessionStorage.removeItem(key);
  else sessionStorage.setItem(key,JSON.stringify(value));
 }catch{}
}

const planningActivityLabels={
 'generate-plan':'Generating user stories','generate-story-plan':'Generating user stories',
 'epic-draft-batch':'Auto-completing Epic drafts','preview-epic-structure':'Planning project-wide Epics',
 'classify-epics':'Scanning approved documentation','clarify-epic':'Updating Epic clarification',
 'deliver-epic':'Delivering approved Epics','sync-epic-structure':'Synchronizing approved Epics',
 'approve-epic':'Approving an Epic','approve-stories':'Approving selected stories',
 'dispatch-approved-delivery':'Processing planning delivery','planning-setup':'Updating the project destination',
 'mode-transition':'Updating the planning mode','adoption-preview':'Reading existing OpenProject work',
};

function epicPlanningDetail(task){
 const {completed,total,unit}=task.counts??{};
 const measured=total>0;
 const stage=task.detail||(task.state==='queued'?'Waiting for the planning worker':'Planning project-wide Epics');
 return stage+(measured?' · '+completed+' of '+total+' '+unit:'');
}
function epicPlanningStages(task){
 if(task.stages)return task.stages;
 // An active worker may still be emitting the progress strings from before the update.
 const detail=task.detail??'';
 const total=/^(Reading outstanding Epic issues|Drafting assumptions)/.test(detail)?3:4;
 if(/^Saving the revised draft/.test(detail))return {completed:3,total};
 if(/^Checking source coverage/.test(detail))return {completed:2,total};
 if(/^(Drafting Epics|Rechecking requirements|Comparing Epic scopes|Screening Epic overlaps|Evaluating Epic overlaps|Validating (requirement )?ownership|Drafting assumptions)/.test(detail))
  return {completed:1,total};
 if(detail)return {completed:0,total};
 return {completed:0,total:1};
}
function showEpicPlanningProgress(status,task){
 if(!status?.isConnected)return;
 const {completed,total}=epicPlanningStages(task);
 const description=epicPlanningDetail(task)+(total>1?' · '+completed+' of '+total+' stages complete':'');
 const markup=esc(description)+(task.executionUrl?' '+link(task.executionUrl,'Open in n8n'):'');
 if(status.innerHTML!==markup){
  status.innerHTML=markup;
 }
 const bar=el('epicReviewProgress');
 bar.hidden=false;
 const partialStage=/^(Checking approved documents|Validating ownership)/.test(task.detail??'');
 const legacyCount=task.detail?.match(/ · (page )?(\d+) of (\d+)/);
 const counts=task.counts??(legacyCount&&{completed:Number(legacyCount[2])-Number(Boolean(legacyCount[1])),total:Number(legacyCount[3])});
 const fraction=partialStage&&counts?.total>0?counts.completed/counts.total:0;
 bar.max=total;
 bar.value=completed+fraction;
}

async function restorePlanningProgress(project,notice,onActive,onSettled){
 if(!session?.login)return;
 const path='features/'+project.id+'/planning-progress';
 let observed=false;
 while(notice.isConnected){
  try{
   const tasks=await api(path);
   if(!notice.isConnected)return;
   if(!tasks.length){
    if(observed){
     notice.hidden=false;
     notice.textContent='Planning activity finished. Loading the latest project state…';
     await onSettled();
    }
    return;
   }
   if(!observed)onActive();
   observed=true;
   const status=el('epicReviewStatus');
   const epicTasks=tasks.filter(task=>task.name==='preview-epic-structure');
   if(status&&epicTasks.length){
    showEpicPlanningProgress(status,{...(epicTasks.find(task=>task.detail)??epicTasks[0]),
     executionUrl:epicTasks.find(task=>task.executionUrl)?.executionUrl});
   }else if(status&&!el('epicReviewProgress').hidden){
    status.textContent='';
    el('epicReviewProgress').hidden=true;
   }
   notice.innerHTML=[...new Set(tasks.filter(task=>!status||task.name!=='preview-epic-structure').map(task=>{
    const label=planningActivityLabels[task.name]||planningLabel(task.name);
    return esc(label)+(task.state==='queued'?' · Queued':' · In progress')+
     (task.detail?' · '+esc(task.detail):'')+
     (task.executionUrl?' '+link(task.executionUrl,'Open in n8n'):'');
   }))].join('<br>');
   notice.hidden=!notice.innerHTML;
  }catch(error){
   if(!notice.isConnected)return;
   notice.hidden=false;
   if([401,403,404].includes(error.status)){notice.textContent=error.message;return;}
   notice.textContent='Reconnecting to planning activity…';
  }
  await new Promise(resolve=>setTimeout(resolve,1500));
 }
}

const epicReviewSelection=new Map();
function savedStoryReviewSummary(saved){
 const plans=new Map();for(const p of saved.plans)if(!plans.has(p.epic_id))plans.set(p.epic_id,p);
 const stories=[...plans.values()].flatMap(p=>p.output.stories.map(s=>({approved:p.approval?.revision===p.revision||p.approval?.planRevision===p.revision&&Boolean(p.approval.items?.[s.id])})));
 return saved.output.epics.length+' approved Epics · '+stories.filter(s=>s.approved).length+' of '+stories.length+' user stories approved';
}
async function readPlanningCheck(path,button){
 try{return await api(path);}
 catch(error){
  if(!button.isConnected||!(/^(aborted|fetch failed|failed to fetch|socket hang up)$/i.test(error.message)||error.name==='AbortError'))throw error;
  return api(path);
 }
}
function planningConnectionAction({bound,inventoryCount,reviewed,busy,canVerify}){
 return {label:bound?'Enable planning':'Verify & save binding',disabled:!!busy||(bound?!(reviewed||inventoryCount===0):!canVerify)};
}
function renderAdoptionComplete(output,trackerProject){
 output.innerHTML='<div class="adoptionHeading adoptionComplete" role="status"><div class="adoptionHeadingText"><h2>Planning enabled <span>#'+String(trackerProject).replace(/[^0-9]/g,'')+'</span></h2><span>Existing work review is complete. Continue with Project Foundation.</span></div><span class="adoptionCompleteBadge">Complete</span></div>';
}
function renderAdoptionInventory(output,result,target,escape,trackerUrl){
 if(result.mode==='incremental'){renderAdoptionComplete(output,result.trackerProject);return {setLocked(){}};}
 const groups=[{key:'ambiguous',title:'Needs review',rows:result.ambiguous||[]},{key:'verified',title:'Included',rows:result.verified||[]},{key:'excluded',title:'Excluded',rows:result.excluded||[]}];
 const offered=new Set(),root=String(trackerUrl||'').replace(/\/+$/,''),count=groups.reduce((n,g)=>n+g.rows.length,0);
 const rows=groups.flatMap(group=>group.rows.map(row=>{
  const selectable=group.key==='ambiguous'&&target==='incremental'&&!offered.has(row.workPackageId);if(selectable)offered.add(row.workPackageId);
  const title=row.title||row.key||'Work package #'+row.workPackageId;
  return '<tr data-adoption-row data-category="'+group.key+'" data-search="'+escape((title+' '+row.workPackageId+' '+(row.type||'')).toLowerCase())+'"><td class="adoptionId">#'+escape(row.workPackageId)+'</td><td class="adoptionTitle">'+(root?'<a href="'+escape(root+'/work_packages/'+encodeURIComponent(row.workPackageId))+'" target="_blank" rel="noopener noreferrer">'+escape(title)+'</a>':escape(title))+'</td><td class="adoptionType">'+escape(row.type==='epic'?'Epic':row.type==='story'?'Story':'Work package')+'</td><td><span class="adoptionState" data-state="'+group.key+'">'+group.title+'</span></td><td class="adoptionPick">'+(selectable?'<label><input type="checkbox" data-adoption-exclude="'+escape(row.workPackageId)+'" aria-label="Exclude #'+escape(row.workPackageId)+' '+escape(title)+'"> Exclude</label>':'<span class="adoptionDash">—</span>')+'</td></tr>';
 })).join('');
 // All mutation/review controls occupy one top-right action group. Search and
 // status filters affect only visibility, never the bulk selection scope.
 output.innerHTML='<div class="adoptionReview"><div class="adoptionHeading"><div class="adoptionHeadingText"><h2>Existing OpenProject work <span>#'+escape(result.trackerProject)+'</span></h2><span data-adoption-selection role="status"></span></div><div class="adoptionActions" role="group" aria-label="Existing work actions"><button type="button" data-adoption-all>Exclude All</button><button type="button" id="adoptionCancel" hidden>Change selection</button><button type="button" class="primary" id="adoptionReview">Confirm selection</button></div></div><div class="adoptionFilters"><input type="search" data-adoption-search placeholder="Search work packages…" aria-label="Search existing work packages"><label>Show <select data-adoption-filter aria-label="Filter work packages by review state"><option value="all">All ('+count+')</option>'+groups.map(g=>'<option value="'+g.key+'">'+g.title+' ('+g.rows.length+')</option>').join('')+'</select></label><span>Exclusions leave OpenProject unchanged.</span></div><div class="adoptionTableWrap"><table><thead><tr><th>ID</th><th>Work package</th><th>Type</th><th>Review state</th><th>Selection</th></tr></thead><tbody>'+rows+'</tbody></table><p class="adoptionEmpty" data-adoption-no-results '+(count?'hidden':'')+'>'+(count?'No matching work packages.':'No existing work packages. Continue with a fresh plan.')+'</p></div><p id="adoptionStatus" role="status" hidden></p></div>';
 const boxes=[...output.querySelectorAll('[data-adoption-exclude]')],all=output.querySelector('[data-adoption-all]'),review=output.querySelector('#adoptionReview'),summary=output.querySelector('[data-adoption-selection]');
 let locked=false;
 const update=()=>{const selected=boxes.filter(b=>b.checked).length;summary.textContent=count+' work packages · '+selected+' / '+boxes.length+' selected to exclude';all.disabled=locked||!boxes.length;all.textContent=boxes.length&&selected===boxes.length?'Undo exclusions':'Exclude All';review.disabled=locked||selected!==boxes.length;};
 all.onclick=()=>{const selected=boxes.every(box=>box.checked);for(const box of boxes)box.checked=!selected;update();};for(const box of boxes)box.onchange=update;
 const search=output.querySelector('[data-adoption-search]'),filter=output.querySelector('[data-adoption-filter]');
 const applyFilters=()=>{const query=search.value.trim().toLowerCase();let visible=0;for(const row of output.querySelectorAll('[data-adoption-row]')){row.hidden=!row.dataset.search.includes(query)||(filter.value!=='all'&&row.dataset.category!==filter.value);if(!row.hidden)visible++;}output.querySelector('[data-adoption-no-results]').hidden=visible>0;};
 search.oninput=applyFilters;filter.onchange=applyFilters;update();
 return {setLocked(value){locked=value;for(const box of boxes)box.disabled=value;all.hidden=value;update();}};
}

function savedStoryPlanApproved(plan){
 return Boolean(plan?.approvalCurrent!==false&&plan?.revision&&(plan.output?.stories?.length||plan.output?.pipeline==='work-first-v1')&&(plan.approval?.revision===plan.revision||plan.approval?.planRevision===plan.revision&&plan.output.stories.every(story=>Boolean(plan.approval.items?.[story.id]))));
}
function planningPublicationNotice(project){
 return project.planningPublicationEnabled===true?'OpenProject publication is enabled. Automation remains stopped.':'OpenProject publication is disabled. Automation remains stopped.';
}
function savedStoryPlanPublished(plan,epicId=plan?.epic_id){
 const ids=[epicId,...(plan?.output?.stories||[]).map(s=>s.id)];
 return Boolean(epicId&&plan?.approval?.publication?.deliveryRevision&&plan?.publicationVerified!==false&&(plan?.output?.stories?.length||plan?.output?.pipeline==='work-first-v1')&&ids.every(id=>plan.receipts?.some(r=>r.local_id===id&&r.state==='confirmed'&&r.tracker_id)));
}
async function refreshPlanningPublicationStatus(project){
 const saved=project.savedPlanningReview,response=await fetch('/planning/api/runs/'+saved.id+'/publication-status');
 const status=await response.json();if(!response.ok)throw Error(status.error||'Could not load publication status');
 for(const plan of status.plans){const current=saved.plans.find(p=>p.id===plan.id);if(current?.revision===plan.revision){current.receipts=plan.receipts;current.publicationVerified=plan.publicationVerified;}}
 return status;
}
function bindPlanningPublication(project,mount,button,statusOnly=false){
 button.onclick=async()=>{
  if(button.disabled)return;
  button.disabled=true;
  const dialog=document.createElement('dialog');dialog.className='wpStoryEditDialog wpPublicationDialog';dialog.setAttribute('aria-labelledby','wpPublicationTitle');
  dialog.innerHTML='<header class="wpPublicationHeading"><span class="wpPublicationEyebrow">OpenProject</span><h3 id="wpPublicationTitle">'+(statusOnly?'OpenProject Status':'Publish approved work')+'</h3><p role="status">'+(statusOnly?'Loading saved publication results…':'Checking approved plans and destination…')+'</p></header>';
  mount.append(dialog);dialog.showModal();let busy=false;
  dialog.oncancel=event=>{if(busy)event.preventDefault();};
  dialog.onclose=()=>{dialog.remove();updateSavedStoryReviewActions(project);};
  async function request(id,action,revision){
   const response=await fetch('/planning/api/runs/'+id+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision})});
   const data=await response.json();if(!response.ok)throw Error(data.error||'OpenProject request failed');return data;
  }
  async function showReconciliation(){
   dialog.querySelector('[data-publication-recovery]')?.remove();
   const stored=await refreshPlanningPublicationStatus(project);
   if(!stored.unresolved?.length)return;
   const section=document.createElement('section');section.setAttribute('data-publication-recovery','');section.innerHTML='<h4>Publication recovery</h4><p>Verify an item after it appears in OpenProject. Missing or duplicate items remain blocked until reconciled.</p><label>Reason for reconciliation<textarea data-reconcile-reason maxlength=2000></textarea></label>';
   for(const intent of stored.unresolved){const plan=project.savedPlanningReview.plans.find(p=>[p.epic_id,...p.output.stories.map(s=>s.id)].includes(intent.resource_id));if(!plan)continue;const verify=document.createElement('button');verify.type='button';verify.textContent='Verify recovered tracker item';verify.onclick=async()=>{verify.disabled=true;try{const reason=section.querySelector('[data-reconcile-reason]').value.trim();if(!reason)throw Error('Enter a reconciliation reason.');const response=await fetch('/planning/api/runs/'+plan.id+'/reconcile',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({resourceId:intent.resource_id,reason})});const result=await response.json();if(!response.ok)throw Error(result.error);verify.textContent='Verified. Retry publication when ready.';}catch(error){dialog.querySelector('[data-publication-status]').textContent=error.message;verify.disabled=false;}};section.append(verify);}
   dialog.querySelector('footer').before(section);
  }
  try{
   const saved=project.savedPlanningReview,plans=[],storedStatus=statusOnly?await refreshPlanningPublicationStatus(project):null;
   for(const epic of saved.output.epics){
    const plan=saved.plans.find(p=>p.epic_id===epic.id);if(!statusOnly&&!savedStoryPlanApproved(plan))throw Error('Approve every current story plan before publication');
    const preview=statusOnly?{projectId:storedStatus.projectId,epic,stories:plan.output.stories}:await request(plan.id,'preview',plan.revision);plans.push({plan,preview});
   }
   if(!dialog.isConnected)return;
   const destinations=[...new Set(plans.map(p=>p.preview.projectId))];if(destinations.length!==1)throw Error('Story plans must share one OpenProject destination');
   const total=plans.reduce((n,p)=>n+p.preview.stories.length,0);
   dialog.innerHTML='<header class="wpPublicationHeading"><span class="wpPublicationEyebrow">OpenProject · Project #'+destinations[0]+'</span><h3 id="wpPublicationTitle">'+(statusOnly?'OpenProject Status':'Publish approved work')+'</h3><p>Existing Epics are reused. Missing Epics and stories are created in Idea.</p>'+providerLink('openproject','projects',destinations[0],'Open project in OpenProject')+'</header>'+
    '<div class="wpPublicationTotals"><div><strong>'+plans.length+'</strong><span>Approved Epics</span></div><div><strong>'+total+'</strong><span>Approved user stories</span></div></div>'+
    '<div class="wpPublicationProgress" data-publish-progress data-state="ready"><div class="wpPublicationProgressHeading"><strong data-publish-heading>Ready to publish</strong><span data-publish-count>0 of '+plans.length+' Epics</span></div><progress max="'+total+'" value="0" aria-label="User stories confirmed in OpenProject"></progress><p data-publication-status role="status">Review the Epics below, then publish when ready.</p></div>'+
    '<ul class="wpPublicationPlans" aria-label="Epic publication progress">'+plans.map(({preview},i)=>'<li data-state="waiting"><span class="wpPublicationEpicNumber">'+String(i+1).padStart(2,'0')+'</span><div class="wpPublicationEpicText"><strong>'+esc(preview.epic.title)+'</strong><small>'+preview.stories.length+' user stories</small></div><span class="wpPublicationBadge" data-state="waiting" data-publish-plan="'+i+'">Waiting</span></li>').join('')+'</ul>'+
    '<footer class="wpPublicationFooter"><p>Grooming, development and QA remain stopped.</p><div class="wpControlRow"><button type="button" data-publication-close>Cancel</button><button type="button" class="primary" data-publication-submit>Publish to OpenProject</button></div></footer>';
   const submit=dialog.querySelector('[data-publication-submit]'),close=dialog.querySelector('[data-publication-close]'),status=dialog.querySelector('[data-publication-status]');close.onclick=()=>dialog.close();
   const progress=dialog.querySelector('[data-publish-progress]'),bar=progress.querySelector('progress'),heading=dialog.querySelector('[data-publish-heading]'),count=dialog.querySelector('[data-publish-count]');
   const setState=(row,state,text)=>{row.dataset.state=state;row.closest('li').dataset.state=state;row.textContent=text;};
   if(statusOnly){
    let confirmed=0,completed=0;
    for(const [i,{plan,preview}] of plans.entries()){
     const published=savedStoryPlanPublished(plan,preview.epic.id);const row=dialog.querySelector('[data-publish-plan="'+i+'"]');
     setState(row,published?'complete':'error',published?'Published':'Needs attention');
     confirmed+=preview.stories.filter(story=>plan.receipts?.some(r=>r.local_id===story.id&&r.state==='confirmed'&&r.tracker_id)).length;if(published)completed++;
    }
    const complete=completed===plans.length;progress.dataset.state=complete?'complete':'error';heading.textContent=complete?'Publication complete':'Publication needs attention';bar.value=confirmed;count.textContent=completed+' of '+plans.length+' Epics published';
    status.textContent=confirmed+' of '+total+' user stories confirmed in OpenProject. Status is based on saved publication results.';submit.hidden=true;close.textContent='Done';return;
   }
   submit.onclick=async()=>{
    if(busy)return;busy=true;submit.disabled=close.disabled=true;progress.dataset.state='publishing';heading.textContent='Checking approved plans';status.textContent='Verifying every plan before publication begins.';submit.textContent='Publishing…';
    try{
     dialog.querySelector('[data-publication-recovery]')?.remove();
     await refreshPlanningPublicationStatus(project);
     // Check all revisions again before the first write.
     for(const {plan} of plans)await request(plan.id,'preview',plan.revision);
     let confirmed=0;const deferred=[];
     for(const [i,{plan,preview}] of plans.entries()){
      const row=dialog.querySelector('[data-publish-plan="'+i+'"]');setState(row,'publishing','Publishing');heading.textContent='Publishing Epic '+(i+1)+' of '+plans.length;status.textContent=preview.epic.title+' · '+confirmed+' of '+total+' stories confirmed.';
      const result=await request(plan.id,'publish',plan.revision);
      if(result.receipts){plan.receipts=result.receipts.map(r=>({local_id:r.localId,tracker_id:r.trackerId,state:r.state}));}
      if(result.phase==='relations_pending'){deferred.push({i,plan,preview});setState(row,'waiting','Verifying prerequisites');continue;}
      if(result.state!=='complete'){setState(row,'error','Needs attention');throw Error(result.error||'Publication stopped with partial results');}
      plan.approval.publication={deliveryRevision:result.deliveryRevision};plan.publicationVerified=true;setState(row,'complete','Published');confirmed+=preview.stories.length;bar.value=confirmed;count.textContent=(i+1)+' of '+plans.length+' Epics published';
     }
     for(const {i,plan,preview} of deferred){const result=await request(plan.id,'publish',plan.revision);if(result.state!=='complete')throw Error(result.error||'Prerequisite relation verification is incomplete');plan.approval.publication={deliveryRevision:result.deliveryRevision};plan.publicationVerified=true;setState(dialog.querySelector('[data-publish-plan="'+i+'"]'),'complete','Published');confirmed+=preview.stories.length;bar.value=confirmed;}
     count.textContent=plans.length+' of '+plans.length+' Epics published';
     progress.dataset.state='complete';heading.textContent='Publication complete';status.textContent='Published '+plans.length+' Epics and '+total+' user stories to OpenProject.';submit.hidden=true;close.textContent='Done';updateSavedStoryReviewActions(project);
    }catch(error){progress.dataset.state='error';heading.textContent='Publication paused';submit.hidden=false;submit.textContent='Retry publication';for(const row of dialog.querySelectorAll('[data-publish-plan][data-state=publishing]'))setState(row,'error','Needs attention');status.textContent=error.message+' Existing work is preserved. Retry publication after resolving the error; confirmed work is reused.';close.textContent='Close';await showReconciliation().catch(recoveryError=>{status.textContent+=' '+recoveryError.message;});}
    finally{busy=false;submit.disabled=close.disabled=false;}
   };
  }catch(error){if(!dialog.isConnected)return;dialog.innerHTML='<header class="wpPublicationHeading"><span class="wpPublicationEyebrow">OpenProject</span><h3 id="wpPublicationTitle">Unable to prepare publication</h3></header><div class="wpPublicationProgress" data-state="error"><p role="alert">'+esc(error.message)+'</p></div><footer class="wpPublicationFooter"><button type="button">Close</button></footer>';dialog.querySelector('button').onclick=()=>dialog.close();}
 };
}

function updateSavedStoryReviewActions(project){
 const button=el('epicReviewAction'),mount=button?.closest('.wpPlanningHeader')?.parentElement;
 if(!mount||!project.savedPlanningReview)return;
 const saved=project.savedPlanningReview;
 const ready=saved.output.epics.length>0&&saved.output.epics.every(epic=>{const p=saved.plans.find(plan=>plan.epic_id===epic.id);return (p?.output?.stories?.length>0||epic.kind==='foundation'&&p?.state==='complete')&&(!p.state||p.state==='complete');});
 const allApproved=ready&&saved.output.epics.every(epic=>savedStoryPlanApproved(saved.plans.find(p=>p.epic_id===epic.id)));
 const allPublished=ready&&saved.output.epics.every(epic=>savedStoryPlanPublished(saved.plans.find(p=>p.epic_id===epic.id),epic.id));
 if(allPublished){
  button.textContent='OpenProject Status';button.disabled=!session?.login;button.removeAttribute('data-approve-all-stories');button.title='View saved OpenProject publication results';
  bindPlanningPublication(project,mount,button,true);
 }else if(allApproved){
  button.textContent='Publish to OpenProject';button.disabled=!session?.login||project.planningPublicationEnabled!==true;button.removeAttribute('data-approve-all-stories');button.onclick=null;
  button.title=planningPublicationNotice(project);
  bindPlanningPublication(project,mount,button);
 }else if(ready){
  button.textContent='Approve all Stories';button.disabled=!session?.login;button.setAttribute('data-approve-all-stories','');button.title='Approve pending stories across all Epics';
  bindApproveAllStories(project,mount);
 }
 for(const panel of mount.querySelectorAll('[data-structure-epic]')){
  const epic=saved.output.epics[Number(panel.dataset.structureEpic)],plan=epic&&saved.plans.find(p=>p.epic_id===epic.id);
  const approve=panel.querySelector('[data-approve-epic-stories]');
  if(approve&&savedStoryPlanApproved(plan)){approve.disabled=true;approve.title='All stories in this Epic are approved';}
 }
}
function bindApproveAllStories(project,mount){
 const button=mount.querySelector('[data-approve-all-stories]');
 if(!button)return;
 button.onclick=async()=>{
  button.disabled=true;
  const dialog=document.createElement('dialog');dialog.className='wpStoryEditDialog wpBulkStoryDialog';
  dialog.setAttribute('aria-labelledby','wpBulkStoryTitle');
  dialog.innerHTML='<h3 id="wpBulkStoryTitle">Approve all user stories</h3><p role="status">Loading current story plans across all Epics…</p>';
  mount.append(dialog);dialog.showModal();
  let busy=false;
  dialog.oncancel=event=>{if(busy)event.preventDefault();};
  dialog.onclose=()=>{button.disabled=!session?.login;dialog.remove();};
  const path='/planning/api/runs/'+project.savedPlanningReview.id+'/approve-all-stories';
  async function request(input){
   const response=await fetch(path,input?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:{});
   const data=await response.json();if(!response.ok)throw Error(data.error||'Could not approve stories');return data;
  }
  try{
   const summary=await request();if(!dialog.isConnected)return;
   const pending=summary.plans.reduce((n,p)=>n+p.pending,0),total=summary.plans.reduce((n,p)=>n+p.total,0);
   const blocked=summary.validation?.executable===false;
   const needsConsent=summary.plans.some(p=>p.uncertainty.some(u=>u.approvalRequired));
   dialog.innerHTML='<form><h3 id="wpBulkStoryTitle">Approve all user stories</h3><p><strong>'+pending+' pending stories</strong> across '+summary.plans.length+' Epics ('+total+' stories total). Already approved stories will be kept.</p><ul class="wpBulkStoryPlans">'+
    summary.plans.map((p,i)=>'<li><span><b>Epic '+String(i+1).padStart(2,'0')+'</b> '+esc(p.title)+'</span><small>'+p.pending+' awaiting approval</small>'+
     (p.uncertainty.length?'<details><summary>Assumptions and uncertainties ('+p.uncertainty.length+')</summary><ul>'+p.uncertainty.map(u=>'<li>'+esc(u.issue)+(u.approvalRequired?' — acceptance required':'')+'</li>').join('')+'</ul></details>':'')+'</li>').join('')+
    '</ul>'+ (blocked?'<ul role="alert">'+summary.validation.findings.map(f=>'<li>'+esc(f.question)+' '+esc(f.action)+'</li>').join('')+'</ul>':'')+'<p>This records approval only. '+esc(planningPublicationNotice(project))+'</p>'+
    (needsConsent?'<label class="wpBulkConsent"><input type="checkbox" class="check" name="acceptUncertainty"> I accept the listed assumptions and uncertainties for all stories being approved.</label>':'')+
    '<p data-bulk-status role="status">'+(pending?'':'All stories are already approved.')+'</p><div class="wpControlRow"><button type="button" data-bulk-cancel>Cancel</button><button type="submit" class="primary"'+(!pending||needsConsent||blocked?' disabled':'')+'>Approve all '+pending+' stories</button></div></form>';
   const form=dialog.querySelector('form'),submit=form.querySelector('[type=submit]'),cancel=form.querySelector('[data-bulk-cancel]'),consent=form.elements.acceptUncertainty;
   cancel.onclick=()=>dialog.close();
   if(consent)consent.onchange=()=>{submit.disabled=blocked||!pending||!consent.checked;};
   form.onsubmit=async event=>{
    event.preventDefault();if(busy||blocked||!pending||needsConsent&&!consent.checked)return;
    busy=true;submit.disabled=cancel.disabled=true;if(consent)consent.disabled=true;
    const status=form.querySelector('[data-bulk-status]');status.textContent='Approving stories across all Epics…';
    try{
     const result=await request({parentRevision:summary.parentRevision,plans:summary.plans.map(p=>({id:p.id,revision:p.revision})),acceptUncertainty:consent?.checked===true});
     for(const run of result.plans){const saved=project.savedPlanningReview.plans.find(p=>p.id===run.id);if(saved)Object.assign(saved,run,{approvalCurrent:true,publicationVerified:false});}
     busy=false;dialog.close();renderSavedPlanningReview(project,mount);
    }catch(error){busy=false;status.textContent=error.message+' Close and reopen this summary to reload the current plans.';cancel.disabled=false;cancel.textContent='Close';}
   };
  }catch(error){if(!dialog.isConnected)return;dialog.innerHTML='<h3 id="wpBulkStoryTitle">Approve all user stories</h3><p role="alert">'+esc(error.message)+'</p><button type="button">Close</button>';dialog.querySelector('button').onclick=()=>dialog.close();}
 };
}

function renderSavedPlanningReview(project,mount){
 const saved=project.savedPlanningReview;
 const storiesReady=saved.output.epics.length>0&&saved.output.epics.every(epic=>{const plan=saved.plans.find(p=>p.epic_id===epic.id);return (plan?.output?.stories?.length>0||epic.kind==='foundation'&&plan?.state==='complete')&&(!plan.state||plan.state==='complete');});
 const epics=saved.output.epics.map(epic=>({id:epic.id,title:epic.title,key:epic.id,developmentPlanHash:saved.revision,developmentPlanSource:epic.id}));
 const structure={registry:[],requirements:[],comparisons:[],merges:[],unmapped:[],conflicts:[],reviews:[],prepared:true,
 groups:saved.output.epics.map(epic=>({key:epic.id,epicId:epic.id,title:epic.title,outcome:epic.purpose,inScope:epic.scope.join('; '),outOfScope:epic.exclusions.join('; '),requirementKeys:[],operation:'CREATE',creationReason:epic.rationale||''}))};
 mount.innerHTML='<div class="wpScanBar wpPlanningHeader"><div class="wpPlanningSummary"><h2>Development Planning</h2><p id="epicReviewStatus" role="status">'+esc(savedStoryReviewSummary(saved))+'</p></div>'+epicReviewToolbar(true,true,storiesReady)+'</div><div id="epicReviewRows"></div>';
 const output=el('epicReviewRows');output.innerHTML=epicStructureMarkup(structure,epics);
 addPanelDivider(el('wpStructureQueue'),'wpQueueDivider','Resize Epic queue',25,55,epicQueueWidth,width=>{epicQueueWidth=width;output.style.setProperty('--wp-queue-share',width/100);});
 bindEpicStructureView(project,output,epicStructureEntries(structure.groups,epics));
 updateSavedStoryReviewActions(project);
 refreshPlanningPublicationStatus(project).then(()=>{if(mount.isConnected)updateSavedStoryReviewActions(project);}).catch(()=>{});
 fetch('/planning/health').then(r=>{if(!r.ok)throw Error('Health check failed');return r.json();}).then(health=>{if(!mount.isConnected)return;project.planningPublicationEnabled=health.publicationEnabled===true;updateSavedStoryReviewActions(project);for(const notice of mount.querySelectorAll('[data-publication-notice]'))notice.textContent=planningPublicationNotice(project);}).catch(()=>{project.planningPublicationEnabled=false;updateSavedStoryReviewActions(project);});
 const review=el('reviewEpicPlan');if(review){review.disabled=false;review.onclick=()=>el('wpEpicPlanDrawer').showModal();}
 for(const id of ['epicReviewAction','regenerateEpics','reviewRegenerateEpics','applyEpicStructure','dryRunEpicStructure']){const button=el(id);if(button&&!(id==='epicReviewAction'&&storiesReady)){button.disabled=true;button.title='Legacy planning tools are unavailable for saved planning results.';}}
}
async function renderBootstrapDevelopmentPlanning(project,mount){
 clearTimeout(mount.developmentPlanningTimer);
 const token=Symbol('development-planning');mount.developmentPlanningToken=token;
 const base='features/'+project.id+'/';
 delete project.savedPlanningReview;
 const current=()=>mount.isConnected&&mount.developmentPlanningToken===token;
 const refresh=()=>{if(current())void renderBootstrapDevelopmentPlanning(project,mount);};
 try{
  const runs=await api(base+'bootstrap'),run=runs[0];
  if(!current())return;
  if(!run){mount.innerHTML='<p>Complete Project Foundation before planning development.</p>';return;}
  const latest=stage=>run.attempts.filter(a=>a.stage===stage&&!a.superseded).sort((a,b)=>b.attempt-a.attempt)[0];
  const architecture=latest('architecture');
  if(architecture?.status!=='approved'||architecture.stale){mount.innerHTML='<p>Approve the current architecture in Project Foundation before planning development.</p>';return;}
  const busy=run.operations?.some(o=>['queued','running'].includes(o.state));
  const owner=latest('epic_planning'),decision=owner?.progress?.deliveryDecision;
  const development=latest('development_plan');
  const planReview='#feature/'+encodeURIComponent(project.id)+'/foundation/development_plan';
  if(development?.status==='approved'&&!development.error?.reset&&!busy){
   const candidate=await api(base+'bootstrap/candidate?attemptId='+encodeURIComponent(development.id));
   if(!current())return;
   if(development.stale||candidate.stale||candidate.progress?.publicationRevision!==candidate.revision||!candidate.progress?.publication?.['development-plan']){
    mount.innerHTML='<h2>Development Planning</h2><p role="status">Epic and story decomposition is on hold until the current development plan is published to Outline.</p><a href="'+planReview+'">Review the development plan and publication</a>';
    return;
   }
  }
  const snapshots=await api(base+'snapshots');
  if(!current())return;
  const saved=snapshots.planningReview;
  const ready=saved?.output?.epics?.length&&saved.output.epics.every(epic=>saved.plans.some(p=>p.epic_id===epic.id&&p.state==='complete'&&(p.output?.stories?.length||epic.kind==='foundation')));
  if(!busy&&ready&&!decision){
   project.savedPlanningReview=saved;renderSavedPlanningReview(project,mount);
   if(development)mount.insertAdjacentHTML('afterbegin','<p><a href="'+planReview+'">Review development plan and publication</a></p>');
   return;
  }
  const failed=run.operations?.find(o=>o.state==='failed'&&['development_plan','epic_planning'].includes(o.input?.stage)&&latest(o.input.stage)?.operation_id===o.id&&!latest(o.input.stage)?.error?.reset);
  mount.innerHTML='<div class="wpScanBar wpPlanningHeader"><div><h2>Development Planning</h2><p role="status">'+
   (busy?'Combining initiatives and Foundation work, deduplicating stories, drafting dependencies and grouping reporting Epics…':decision?'Review the master stories, draft dependencies and reporting Epics, then approve the complete plan.':'Create proposed Foundation and feature Epics and user stories from the approved architecture.')+
   '</p><p>Review and approve the complete plan here, then select Publish to OpenProject. Remaining details are handled during story grooming.</p></div><button type="button" class="primary" data-plan-development '+(busy?'disabled':'')+'>'+(decision?'Review complete plan':latest('development_plan')&&!latest('development_plan').error?.reset?'Continue Development Planning':'Start step 4: Prepare development plan')+'</button></div><p data-development-notice role="status"></p><div data-development-review></div>';
  const button=mount.querySelector('[data-plan-development]'),notice=mount.querySelector('[data-development-notice]');
  const proceed=async save=>{
   button.disabled=true;
   try{if(save)await save();await window.resumeFoundationProgress(api,base,run,{developmentPlanning:true});refresh();return true;}
   catch(error){notice.textContent=error.message;button.disabled=false;return false;}
  };
  button.onclick=()=>void proceed();
  if(decision&&!busy)await window.renderFoundationDeliveryReview(project,mount.querySelector('[data-development-review]'),{decision,esc,approveButton:button,onApprove:save=>proceed(save),onLoadActivity:()=>api(base+'activity?activityType=delivery-review&bootstrapRunId='+encodeURIComponent(run.id)+'&proposalId='+encodeURIComponent(decision.runId)),onRequestChanges:async feedback=>{
   button.disabled=true;
   try{await api(base+'bootstrap/delivery-feedback',{runId:run.id,...feedback});refresh();return true;}catch(error){notice.textContent=error.message;button.disabled=false;return false;}
  }});
  if(!busy&&!decision&&failed)notice.textContent=failed.result?.error||'';
  if(development)notice.insertAdjacentHTML('afterend','<p><a href="'+planReview+'">Review development plan and publication</a></p>');
  if(busy&&current())mount.developmentPlanningTimer=setTimeout(refresh,5000);
 }catch(error){if(current())mount.textContent=error.message;}
}
function renderEpicReviews(project,mount,{restoreOnly=false}={}){
 if(requiresFoundationSetup(project)){
  mount.innerHTML=section('Foundation setup required','<p>Connect OpenProject and approve the architecture before starting Development Planning.</p><button type="button" data-open-foundation>Open Foundation setup</button>');
  mount.querySelector('[data-open-foundation]').onclick=()=>{location.hash='#feature/'+project.id+'/foundation';};
  return;
 }
 if(project.bootstrapEnabled){void renderBootstrapDevelopmentPlanning(project,mount);return;}
 if(project.savedPlanningReview){renderSavedPlanningReview(project,mount);return;}
 if(!project.planningLifecycle||project.publicationMode!=='incremental')return;
 if(!session?.login){mount.innerHTML=
  '<p class="stepWait">Sign in to scan documentation and record Epic review decisions.</p>'+epicReviewToolbar(true);return;}
 const base='features/'+project.id+'/';
 mount.innerHTML='<div class="wpScanBar wpPlanningHeader"><div class="wpPlanningSummary"><h2>Development Planning</h2>'+
  '<p id="epicReviewStatus" role="status">Loading saved results…</p>'+
  '<progress id="epicReviewProgress" value="0" aria-label="Epic planning stages complete" aria-describedby="epicReviewStatus" hidden></progress></div>'+
  epicReviewToolbar(true,project.epicStructure)+'</div><details id="epicScanIssues" hidden><summary></summary><ul></ul></details><div id="epicReviewRows"></div>';
 const output=el('epicReviewRows'),status=el('epicReviewStatus');
 const reviewButton=el('epicReviewAction'), regenerateButton=el('regenerateEpics');
 const approvedEpics=project.planningEpics||[];
 let structureActionBlocked=false,structureLoaded=false;
 const reviewPlanButton=el('reviewEpicPlan');
 const supplemental=document.createElement('div');
 mount.append(supplemental);
 function bindStoryPanels(){
  const represented=new Set([...output.querySelectorAll('[data-story-epic]')].map(row=>row.dataset.storyEpic));
  const remaining=approvedEpics.filter(epic=>!represented.has(epic.id));
  supplemental.innerHTML=remaining.length?section('Approved Epics',remaining.map(epic=>
   epicStoryPanel(epic,epic.key+' · OpenProject #'+epic.trackerWorkPackageId+' · Stories')).join('')):'';
  bindEpicStoryPanels(project,output);
  bindEpicStoryPanels(project,supplemental);
 }
 const scanKey='autopm.epic-scan.'+project.id;
 let scanComplete=Boolean(project.epicScanComplete), reviewBusy=false, reviewRows=[], reviewRowsLoaded=false;
 let draftStatusPending=true,draftBatch=null,draftStatusUnavailable=false;
 let scanReset=project.epicScanReset??null;
 const scanCheckpointKey=()=>scanKey+'.pending.'+project.publicationEpoch+'.'+(scanReset??'initial');
 const modelPause='Recover the Ollama model lane, then retry.';
 let scanCheckpoint=null;
 try{scanCheckpoint=JSON.parse(sessionStorage.getItem(scanCheckpointKey()));}catch{}
 function saveScanCheckpoint(checkpoint){
  scanCheckpoint=checkpoint;
  try{
   if(checkpoint)sessionStorage.setItem(scanCheckpointKey(),JSON.stringify(checkpoint));
   else sessionStorage.removeItem(scanCheckpointKey());
  }catch{}
 }
 function showScanPause(){
  const {sources,completed,failures,quarantined}=scanCheckpoint;
  showScanIssues(scanCheckpoint);
  status.textContent='Scan paused. '+completed.length+' of '+sources.length+' documents scanned, '+
   (sources.length-completed.length-failures.length)+' remaining.'+
   (quarantined?' '+modelPause:'');
  if(quarantined)showModelLaneAlert();
 }
 let selection=epicReviewSelection.get(project.id)??planningSession(project,'epic'),activeFilter='all',queryText='';
 const collapsedCategories=new Set();
 const archivedCategory=Symbol('Archived');
 const sourceLabel=sourceId=>{
  const docs=project.content?.documentation,entry=Object.entries(docs?.exports||{}).find(([,id])=>id===sourceId);
  if(entry){
   if(docs.stagedPages?.[entry[0]])return docs.stagedPages[entry[0]].title;
   const parts=entry[0].replace(/\.json$/i,'').split('/');
   if(parts[0]==='technical'&&parts[1]==='lld')parts.splice(3);
   return planningLabel(parts.join(' · ').replaceAll('-',' ')).replace(/\b(?:lld|hld|api|qa|ui|ux|rag)\b/gi,value=>value.toUpperCase());
  }
  const manual=Object.values(docs?.manualPages||{}).find(doc=>doc.id===sourceId);
  if(manual)return manual.title;
  const approved=project.content?.approved?.find(doc=>doc.id===sourceId);
  return approved?.title?approved.title.replace(/\bpm\b/gi,'PM'):'Approved document · '+sourceId.slice(0,8);
 };
 async function load(){
  const rows=await api(base+'epic-proposals');
  if(!output.isConnected)return [];
  reviewRows=rows;
  reviewRowsLoaded=true;
  updateReviewButtons();
  const epics=project.planningEpics||[];
  function badge(row){
   if(row.status==='archived')return ['neutral','Archived','closed'];
   if(row.epic_state==='active')return ['success','Stories Ready','closed'];
   if(row.epic_state==='awaiting_approval')return ['indigo','Delivered','action'];
   if(row.epic_state==='creating')return ['blue','Proposed','action'];
   if(row.status==='linked')return ['success','Linked','closed'];
   if(row.status==='rejected')return ['neutral','Rejected','closed'];
   if(row.proposal.classification==='documentation_only')return ['neutral','Doc Only','closed'];
   if(row.proposal.proposedMatch)return ['blue','Match Found','action'];
   if(row.proposal.classification==='unclear')return ['neutral','Unclear','action'];
   return epicNeedsDetails(row.proposal)?['amber','Needs Information','blocked']:row.proposal.plan?
    ['green','Ready','action']:['amber','Needs Plan','blocked'];
  }
  function stateBadge(row){
   const [tone,label]=badge(row);
   return '<span class="epicState" data-tone="'+tone+'">'+label+'</span>';
  }
  const cards=rows.map((row,index)=>{
   const sourceId=row.source_page_id||'unknown';
   const reviewable=row.status==='in_review'&&!row.epic_id;
   const needsDetails=!row.epic_id&&['in_review','waiting_for_dev_plan'].includes(row.status)&&epicNeedsDetails(row.proposal);
   const clarification=row.proposal.clarification;
   const canPlan=reviewable&&row.proposal.plan&&(
    row.proposal.classification==='new_development'||
    (row.proposal.classification==='existing_development'&&!row.proposal.proposedMatch));
   const canLink=reviewable&&epics.length>0,canReject=reviewable||(needsDetails&&row.status==='waiting_for_dev_plan');
   const canReopen=!row.epic_id&&row.status==='rejected';
   const canArchive=!row.epic_id&&['in_review','waiting_for_dev_plan','documentation_only','rejected'].includes(row.status);
   const canApprove=row.epic_state==='awaiting_approval';
   const canDeliver=!canApprove&&readyForApproval(row);
   const source=docLink(project,{id:row.source_page_id,title:sourceLabel(sourceId)});
   const outlineReviewLink=(url,label)=>outlineLink(url,label);
   const planLink=row.proposal.plan?.url&&outlineReviewLink(row.proposal.plan.url,'Open development plan ↗');
   const intakeLink=clarification?.intake?.url&&outlineReviewLink(clarification.intake.url,'Open clarification page ↗');
   const title=esc(row.proposal.title.replace(/\bpm\b/gi,'PM'));
   const editableChat=Boolean(needsDetails||canPlan);
   const clarificationForm=editableChat||clarification?
    epicPlanningChat(clarification,needsDetails||!clarification,planLink,intakeLink,editableChat):'';
   const actionButton=(action,label,enabled,primary=false)=>'<button type="button"'+(enabled&&primary?' class="primary"':'')+
    ' data-epic-action="'+action+'"'+(enabled?'':' disabled')+'>'+label+'</button>';
   const evidenceId='wpEpicEvidence-'+index;
   const lifecycleActions='<div class="wpEpicActions" role="group" aria-label="Epic lifecycle actions">'+
    (project.epicStructure?'':actionButton('deliver-epic','Deliver to OpenProject',canDeliver,true))+
    actionButton('approve-epic','Approve Epic',canApprove,true)+
    '<button type="button" data-open-evidence aria-haspopup="dialog" aria-controls="'+evidenceId+'">Source and evidence</button></div>';
   const linkControls='<div class="wpLinkEpic">'+(canLink?'<select aria-label="Existing Epic" data-epic-id>'+
    epics.map(epic=>'<option value="'+esc(epic.id)+'"'+(epic.id===row.proposal.proposedMatch?.epicId?' selected':'')+'>'+esc(epic.key)+'</option>').join('')+
    '</select>':'')+actionButton('link','Link Epic',canLink)+'</div>';
   const match=row.proposal.proposedMatch;
   const context='<dialog id="'+evidenceId+'" class="wpDrawer wpEpicEvidence" aria-labelledby="'+evidenceId+'-title">'+
    '<div class="wpEvidenceHeader"><h2 id="'+evidenceId+'-title">Source and evidence</h2>'+
    '<form method="dialog"><button autofocus>Close</button></form></div>'+
    '<h3>'+title+'</h3><p>'+source+'</p>'+
    (row.proposal.evidence?'<blockquote>'+esc(row.proposal.evidence)+'</blockquote>':'<p>No evidence excerpt was saved for this initiative.</p>')+
    (row.proposal.supportingSources?.length?'<h3>Supporting documents</h3><ul>'+
     row.proposal.supportingSources.map(support=>'<li>'+docLink(project,{id:support.sourceId,title:sourceLabel(support.sourceId)})+
      (support.evidence?'<blockquote>'+esc(support.evidence)+'</blockquote>':'')+
      (support.planUrl?outlineReviewLink(support.planUrl,'Open associated development plan ↗'):'')+'</li>').join('')+'</ul>':'')+
    '</dialog>';
   const approvedEpic=approvedEpics.find(epic=>epic.id===row.epic_id);
   return '<article data-epic-row="'+index+'"><header class="epicRowHeading"><div><div class="wpEpicTitle"><h3>'+title+'</h3>'+stateBadge(row)+'</div>'+
    '<p>'+esc(sourceLabel(sourceId))+'<span data-item-position role="status"></span></p></div>'+
    '<div class="wpReviewHeader">'+
    '<div class="wpReviewDecisions">'+linkControls+
    (canReopen?actionButton('reopen','Re-Open Proposal',true):actionButton('reject','Reject proposal',canReject))+
    (row.status==='archived'?actionButton('unarchive','Unarchive',true):
     canArchive?actionButton('archive','Archive',true):'')+'</div>'+
    '<div class="wpReviewNavigation"></div></div></header>'+
    lifecycleActions+
    clarificationForm+
    (row.tracker_wp_id||match||(planLink&&!clarificationForm)?'<div class="wpEpicOverview">'+
     (row.tracker_wp_id?'<p>OpenProject #'+esc(row.tracker_wp_id)+'</p>':'')+
     (match?'<div><strong>Suggested match · '+esc(epics.find(epic=>epic.id===match.epicId)?.key||'Existing Epic')+
      '</strong><p>'+esc(match.reason)+'</p></div>':'')+
     (planLink&&!clarificationForm?'<div>'+planLink+'</div>':'')+'</div>':'')+
    (approvedEpic?epicStoryPanel(approvedEpic):'')+context+'</article>';
  });
  output.innerHTML=epicQueueMarkup({id:'wpInitiativeQueue',searchId:'wpEpicSearch',searchLabel:'Search initiatives',
   filters:[['all','All'],['action','Needs Decision'],['blocked','Needs Information'],['closed','Reviewed']]})+
   '<div class="wpInspector">'+epicItemNavigation('Navigate initiatives')+
   cards.join('')+'<p id="wpNoResults" class="stepWait"></p></div>';
  bindStoryPanels();
  addPanelDivider(el('wpInitiativeQueue'),'wpQueueDivider','Resize initiative queue',25,55,epicQueueWidth,width=>{
   epicQueueWidth=width;
   output.style.setProperty('--wp-queue-share',width/100);
  });
  const itemNav=el('wpItemNav');
  const queue=el('wpQueueRows'),search=el('wpEpicSearch'),filter=el('wpEpicFilter');
  search.value=queryText;
  for(const button of filter.querySelectorAll('button'))button.onclick=()=>{
   activeFilter=button.dataset.filter;
   drawQueue();
  };
  const panels=[...output.querySelectorAll('[data-epic-row]')];
  for(const panel of panels){
   const button=panel.querySelector('[data-open-evidence]');
   const drawer=panel.querySelector('.wpEpicEvidence');
   button.onclick=()=>drawer.showModal();
  }
  function drawQueue(){
   const query=search.value.trim().toLowerCase();
   const matches=rows.map((row,index)=>({row,index})).filter(({row})=>{
    const [, , queueFilter]=badge(row);
    return (activeFilter==='all'||activeFilter===queueFilter)&&
     (row.proposal.title+' '+sourceLabel(row.source_page_id||'unknown')).toLowerCase().includes(query);
   });
   const groups=new Map();
   const archived=[];
   for(const entry of matches){
    if(entry.row.status==='archived'){archived.push(entry);continue;}
    const category=sourceLabel(entry.row.source_page_id||'unknown');
    if(!groups.has(category))groups.set(category,[]);
    groups.get(category).push(entry);
   }
   if(archived.length)groups.set(archivedCategory,archived);
   const visible=[...groups.values()].flat();
   const key=row=>JSON.stringify([row.source_page_id,row.initiative_key]);
   const selected=visible.find(({row})=>key(row)===selection)||visible[0];
   if(selected){
    selection=key(selected.row);
    planningSession(project,'epic',selection);
   }
   const position=visible.indexOf(selected);
   if(selected){
    const panel=panels[selected.index];
    const navigation=panel.querySelector('.wpReviewNavigation');
    if(itemNav.parentElement!==navigation)navigation.append(itemNav);
    panel.querySelector('[data-item-position]').textContent=' · Item '+(position+1)+' of '+visible.length;
   }
   itemNav.hidden=!selected;
   for(const [id,offset] of [['wpPrev',-1],['wpNext',1]]){
    const button=el(id),target=selected&&visible[position+offset];
    button.disabled=!target;
    button.onclick=()=>{
     if(!target)return;
     selection=key(target.row);
     drawQueue();
     if(button.disabled)queue.querySelector('[aria-pressed="true"]')?.focus();
     else button.focus();
    };
   }
   for(const button of filter.querySelectorAll('button'))
    button.setAttribute('aria-pressed',String(button.dataset.filter===activeFilter));

   for(const [index,panel] of panels.entries())panel.hidden=index!==selected?.index;
   if(selected){
    const log=panels[selected.index].querySelector('.wpChatLog');
    if(log)log.scrollTop=log.scrollHeight;
   }
   const empty=el('wpNoResults');
   empty.hidden=Boolean(selected);
   empty.textContent=rows.length?(activeFilter==='action'&&!query?'No initiatives currently need a decision.':'No initiatives match these filters.'):'No saved initiatives. Generate Epics to begin.';
   queue.innerHTML=[...groups].map(([category,entries])=>
    '<details class="wpQueueCategory"'+(collapsedCategories.has(category)?'':' open')+'><summary class="wpCategory">'+
    esc(category===archivedCategory?'Archived':category)+' <small>'+entries.length+'</small></summary>'+
    entries.map(({row,index})=>'<button type="button" data-wp-row="'+index+'" aria-pressed="'+(index===selected?.index)+'"><strong>'+
     esc(row.proposal.title.replace(/\bpm\b/gi,'PM'))+'</strong>'+stateBadge(row)+'</button>').join('')+'</details>').join('');
   for(const [index,category] of [...groups.keys()].entries()){
    const disclosure=queue.children[index];
    disclosure.ontoggle=()=>{
     if(!disclosure.isConnected)return;
     if(disclosure.open)collapsedCategories.delete(category);
     else collapsedCategories.add(category);
    };
   }
   for(const button of queue.querySelectorAll('button'))button.onclick=()=>{
    selection=key(rows[Number(button.dataset.wpRow)]);
    drawQueue();
    queue.querySelector('[aria-pressed="true"]')?.focus();
   };
  }
  search.oninput=()=>{queryText=search.value;drawQueue();};
  drawQueue();
  output.querySelectorAll('[data-epic-clarification]').forEach(form=>{
   const row=rows[Number(form.closest('[data-epic-row]').dataset.epicRow)];
   const draftKey=JSON.stringify([project.id,row.source_page_id,row.initiative_key]);
   const input=form.elements.namedItem('reply');
   if(!input)return;
   input.value=epicChatDrafts.get(draftKey)||'';
   input.oninput=()=>{if(input.value)epicChatDrafts.set(draftKey,input.value);else epicChatDrafts.delete(draftKey);};
   input.onkeydown=event=>{
    if(event.key!=='Enter'||event.shiftKey||event.isComposing)return;
    event.preventDefault();
    if(!form.querySelector('.sendChat').disabled)form.requestSubmit(form.querySelector('.sendChat'));
   };
   const consent=form.elements.namedItem('consent'),assume=form.querySelector('[value=assume]');
   if(consent)consent.onchange=()=>{assume.disabled=!consent.checked;};
   form.onsubmit=async event=>{
   event.preventDefault();
   const notice=form.querySelector('[data-clarification-status]'),mode=event.submitter?.value||'reply';
   if(form.getAttribute('aria-busy')==='true')return;
   if(draftStatusPending||draftBatch?.running){notice.textContent='Wait for Epic auto-completion to finish.';return;}
   const reply=form.elements.namedItem('reply')?.value.trim();
   if(mode==='reply'&&!reply){notice.textContent='Enter a reply to continue.';return;}
   if(mode==='assume'&&!consent?.checked)return;
   if(mode==='reset'&&!window.confirm('Reset this Epic conversation? This clears its saved replies, assumptions and plan review.'))return;
   const correction=mode==='correct'?{
    question:form.elements.namedItem('correctionQuestion').value,
    answer:form.elements.namedItem('correctionAnswer').value.trim(),
   }:undefined;
   if(correction&&!correction.answer){notice.textContent='Enter a confirmed answer.';return;}
   const questions=row.proposal.clarification?.questions||[];
   const answers=(mode==='reply'||mode==='assume')&&reply&&questions.length?
    questions.map((_,index)=>index===0?reply:''):undefined;
   const note=mode==='reply'&&!questions.length?reply:undefined;
   if(consent){consent.checked=false;assume.disabled=true;}
   const buttons=[...form.querySelectorAll('button:enabled')];
   for(const button of buttons)button.disabled=true;
   if(consent)consent.disabled=true;
   input.readOnly=true;
   form.setAttribute('aria-busy','true');
   notice.textContent=mode==='reset'?'Resetting the conversation…':mode==='confirm'?'Recording plan review…':mode==='assume'?
    'Drafting provisional assumptions…':'Reviewing the Epic context…';
   try{
    const result=await api(base+'clarify-epic',{sourceId:row.source_page_id,initiativeKey:row.initiative_key,
     proposalHash:row.proposalHash,answers,correction,note,resetChat:mode==='reset'?true:undefined,assumeMissing:mode==='assume'?true:undefined,
     confirmReview:mode==='confirm'?true:undefined,epoch:project.publicationEpoch});
    if(mode==='reset'||mode==='reply'||(mode==='assume'&&answers))epicChatDrafts.delete(draftKey);
    status.textContent=mode==='reset'?'Epic conversation reset.':mode==='confirm'?'Plan review recorded. You can now deliver the Epic to OpenProject.':
     result.status==='in_review'?'Development plan ready. Review it in the Epic conversation.':'The planning assistant has a follow-up question.';
    await load();
    const panel=output.querySelector('[data-epic-row]:not([hidden])');
    if(panel?.dataset.epicRow===form.closest('[data-epic-row]')?.dataset.epicRow)
     (mode==='confirm'?panel.querySelector('[data-epic-action=deliver-epic]:enabled'):
      panel.querySelector('.wpEpicChat [name=reply]')||panel.querySelector('.wpEpicChat h4'))?.focus();
   }catch(error){notice.textContent=error.message;}
   finally{
    for(const button of buttons)button.disabled=false;
    if(assume)assume.disabled=true;
    if(consent)consent.disabled=false;
    input.readOnly=false;
    form.removeAttribute('aria-busy');
   }
   };
  });
  output.querySelectorAll('[data-epic-action]').forEach(control=>control.onclick=async()=>{
   if(draftStatusPending||draftBatch?.running){status.textContent='Wait for Epic auto-completion to finish.';return;}
   const panel=control.closest('[data-epic-row]');
   const row=rows[Number(panel.dataset.epicRow)],action=control.dataset.epicAction;
   if(action==='archive'&&!window.confirm('Archive this initiative? It will be excluded from further Epic processing.'))return;
   control.disabled=true;
   try{
    if(action==='deliver-epic')await deliverReadyEpic(row);
    else if(action==='approve-epic')await api(base+action,{epicId:row.epic_id,epoch:project.publicationEpoch});
    else await api(base+'decide-epic',{sourceId:row.source_page_id,initiativeKey:row.initiative_key,
     proposalHash:row.proposalHash,decision:action,epicId:panel.querySelector('[data-epic-id]')?.value,
     epoch:project.publicationEpoch});
    if(action==='approve-epic'){
     const selectionKey=JSON.stringify([row.source_page_id,row.initiative_key]);
     epicReviewSelection.set(project.id,selectionKey);
     planningSession(project,'epic',selectionKey);
     await route();
     return;
    }
    status.textContent=action==='deliver-epic'?'Epic delivered to OpenProject.':action==='archive'?'Initiative archived.':action==='unarchive'?'Initiative restored.':
     action==='reopen'?'Proposal reopened.':'Epic decision recorded.';
    await load();
   }catch(error){
    status.textContent=error.message;
    if(action==='deliver-epic')await load().catch(()=>{});
   }
   finally{control.disabled=false;}
  });
  return rows;
 }
 async function runReviewAction(message,run){
  if(reviewBusy)return;
  reviewBusy=true;
  updateReviewButtons();
  status.innerHTML=progressIcon+' '+esc(message);
  try{
   await run();
  }catch(error){status.textContent=error.message;}
  finally{reviewBusy=false;updateReviewButtons();}
 }
 const epoch=project.publicationEpoch;
 const isDevelopment=proposal=>!proposal.proposedMatch&&['new_development','existing_development'].includes(proposal.classification);
 const epicNeedsDetails=proposal=>isDevelopment(proposal)&&
  (!proposal.plan||(proposal.plan.generated&&!proposal.clarification?.ready));
 const unproposed=row=>!row.epic_id&&['in_review','waiting_for_dev_plan'].includes(row.status);
 const readyForApproval=row=>row.epic_state==='awaiting_approval'||(!project.epicStructure&&
  (row.epic_state==='creating'||(unproposed(row)&&row.status==='in_review'&&isDevelopment(row.proposal)&&!epicNeedsDetails(row.proposal))));
 const pendingEpics=rows=>rows.filter(row=>row.epic_state!=='active'&&
  !['linked','rejected','archived','documentation_only'].includes(row.status)&&
  (row.epic_id||isDevelopment(row.proposal)));
 function updateReviewButtons(){
  if(project.epicStructure){
   reviewButton.disabled=reviewBusy||structureActionBlocked;
   regenerateButton.disabled=reviewBusy||!structureLoaded;
   reviewPlanButton.disabled=reviewBusy||!structureLoaded;
   for(const button of output.querySelectorAll('[data-epic-decision],#reviewAutoResolve,[data-issue-feedback]'))button.disabled=reviewBusy;
   return;
  }
  const pending=pendingEpics(reviewRows);
  const drafting=draftStatusPending||draftBatch?.running;
  const generate=scanCheckpoint||!scanComplete||
   (!pending.length&&!approvedEpics.length&&!reviewRows.some(row=>row.epic_state==='active'));
  const complete=!generate&&pending.some(row=>unproposed(row)&&epicNeedsDetails(row.proposal));
  const busy=reviewBusy||drafting;
  const stories=!generate&&!pending.length&&approvedEpics.length>0;
  reviewButton.textContent=stories?'Generate User Stories':generate?'Generate Epic Proposal':complete?'Auto-Complete Epics':'Approve Epics';
  reviewButton.onclick=stories?generateUserStories:generate?()=>runReviewAction('Reading approved documentation…',scanAndRefresh):
   complete?autoCompleteEpics:approveAllEpics;
  reviewButton.title=complete&&draftStatusUnavailable?'Auto-completion status could not be loaded.':
   !stories&&!generate&&!complete&&!pending.length?'No Epics are ready for approval.':
   !generate&&!complete&&!pending.every(readyForApproval)?'Some Epics are still awaiting delivery or review.':'';
  reviewButton.disabled=!reviewRowsLoaded||busy||Boolean(reviewButton.title);
  const publicationStarted=reviewRows.some(row=>row.publication_started);
  const hasScan=Boolean(reviewRows.length||scanComplete||scanCheckpoint);
  regenerateButton.disabled=!reviewRowsLoaded||reviewBusy||drafting||draftStatusUnavailable||publicationStarted||!hasScan;
  regenerateButton.title=publicationStarted?'OpenProject delivery has started or an Epic is linked.':
   !hasScan?'Scan approved documentation to generate Epic reviews first.':'';
 }
 const proposalInput=row=>({sourceId:row.source_page_id,initiativeKey:row.initiative_key,proposalHash:row.proposalHash,epoch});
 async function deliverReadyEpic(row){
  let {epic_id:epicId,intent_id:intentId}=row;
  if(!epicId){
   const input=proposalInput(row);
   if(!row.proposal.clarification?.review){
    const reviewed=await api(base+'clarify-epic',{...input,confirmReview:true});
    input.proposalHash=reviewed.proposalHash;
   }
   ({epicId,intentId}=await api(base+'decide-epic',{...input,decision:'propose'}));
  }
  if(row.epic_state!=='awaiting_approval'){
   const result=await api(base+'deliver-epic',{intentId,epoch,key:crypto.randomUUID()});
   if(result.operationId){
    const operation=await waitForN8nOperation(project.id,result,operation=>{
     if(operation.executionUrl)status.innerHTML='Delivering Epic… '+link(operation.executionUrl,'Open in n8n');
    },()=>output.isConnected);
    if(operation.state!=='succeeded')
     throw Error(operation.error||'Epic delivery is unfinished. See the project activity for its n8n run.');
   }
  }
  return epicId;
 }
 async function processRows(rows,message,run){
  let completed=0;
  const failures=[];
  for(const [index,row] of rows.entries()){
   status.textContent=message+' '+(index+1)+' of '+rows.length+'…';
   try{await run(row);completed++;}
   catch(error){failures.push((row.proposal?.title??row)+': '+error.message);}
  }
  return {completed,failures};
 }
 const failureNote=({failures})=>failures.length?' '+failures.length+' failed. '+failures.join(' | '):'';
 function showScanIssues({failures,warnings=[]}){
  const details=el('epicScanIssues');
  const issues=[...failures,...warnings];
  details.hidden=!issues.length;
  details.querySelector('summary').textContent=[
   failures.length?failures.length+' documents failed':'',
   warnings.length?warnings.length+' documents had skipped candidates':'',
  ].filter(Boolean).join(' · ');
  details.querySelector('ul').innerHTML=issues.map(issue=>'<li>'+esc(issue)+'</li>').join('');
 }
 async function scan(){
  const sources=await api(base+'epic-scan-sources');
  if(!scanCheckpoint||JSON.stringify([...sources].sort())!==JSON.stringify([...scanCheckpoint.sources].sort()))
   saveScanCheckpoint({sources,completed:[],failures:[],failedSources:[]});
  const checkpoint=scanCheckpoint;
  checkpoint.quarantined=false;
  checkpoint.warnings??=[];
  el('epicScanIssues').hidden=true;
  const attempted=new Set([...checkpoint.completed,...checkpoint.failedSources]);
  for(const sourceId of sources){
   if(!output.isConnected)break;
   if(attempted.has(sourceId))continue;
   const message='Scanning approved document '+(checkpoint.completed.length+checkpoint.failures.length+1)+' of '+sources.length+'…';
   status.innerHTML=progressIcon+' '+esc(message);
   const key=checkpoint.requestKey??crypto.randomUUID();
   checkpoint.requestKey=key;
   saveScanCheckpoint(checkpoint);
   try{
    let result=await api(base+'classify-epics',{sourceId,epoch,scanReset,includeWarnings:true,key});
    if(result.operationId){
     const operation=await waitForN8nOperation(project.id,result,operation=>{
      if(operation.executionUrl&&!status.querySelector('a'))status.innerHTML=progressIcon+' '+esc(message)+' '+link(operation.executionUrl,'Open in n8n');
     },()=>output.isConnected);
     if(!output.isConnected)break;
     if(operation.state!=='succeeded')
      throw Object.assign(Error(operation.error||'Epic classification failed. See the project activity for its n8n run.'),{code:operation.code});
     result=operation.result;
    }
    if(!output.isConnected)break;
    if(result?.warnings?.length)checkpoint.warnings.push(sourceLabel(sourceId)+': '+result.warnings.join(' '));
    checkpoint.completed.push(sourceId);
   }catch(error){
    if(!output.isConnected)break;
    if(isModelLaneQuarantine(error)){
     delete checkpoint.requestKey;
     checkpoint.quarantined=true;
     if(output.isConnected)saveScanCheckpoint(checkpoint);
     return checkpoint;
    }
    checkpoint.failedSources.push(sourceId);
    checkpoint.failures.push(sourceLabel(sourceId)+': '+(error.code==='OLLAMA_TOKEN_REPEAT'?
     'Epic proposal generation stopped. See Activity Log for details.':error.message));
   }
   delete checkpoint.requestKey;
   if(output.isConnected)saveScanCheckpoint(checkpoint);
  }
  return checkpoint;
 }
 async function planEpicStructure({force=false,refreshRegistry=true,resolution,prepare=false,fullReplan=false}={}){
  const n8nRequestId=scanCheckpoint?.structureRequestId??crypto.randomUUID();
  saveScanCheckpoint({phase:'structure',structureRequestId:n8nRequestId,force,refreshRegistry,resolution,prepare,fullReplan});
  const drawerNotice=el('wpEpicPlanDrawer')?.open?el('wpEpicPlanReviewStatus'):null;
  let stage={detail:'Submitting the planning request'},executionUrl,polling=false,finished=false;
  function showStage(){
   if(finished)return;
   showEpicPlanningProgress(status,{...stage,executionUrl});
   if(drawerNotice?.isConnected)drawerNotice.textContent=epicPlanningDetail(stage);
  }
  showStage();
  async function pollStage(){
   if(polling||finished||!status.isConnected)return;
   polling=true;
   try{
    const operations=await api(base+'planning-progress');
    const active=operations.find(operation=>operation.name==='preview-epic-structure'&&operation.detail);
    if(active&&!finished){
     stage=active;
     executionUrl=operations.find(operation=>operation.name===active.name&&operation.executionUrl)?.executionUrl??executionUrl;
     showStage();
    }
   }catch{/* The planning request reports its own errors. */}
   finally{polling=false;}
  }
  const timer=null;
  try{
   const response=await api(base+'preview-epic-structure',{force,refreshRegistry,n8nRequestId,resolution,prepare,fullReplan});
   const draft=await resolveN8nResult(project.id,response,operation=>{
    executionUrl=operation.executionUrl??executionUrl;
    if(!stage.name)stage={state:operation.state};
    showStage();
    void pollStage();
   },()=>output.isConnected);
   if(!output.isConnected)return;
   saveScanCheckpoint(null);
   renderStructure(draft);
   if(drawerNotice&&el('wpEpicPlanDrawer')?.open)el('wpEpicPlanReviewStatus').textContent=draft.reviewNotice||'Draft updated. Review any remaining decisions or issues.';
   status.textContent='';
  }catch(error){
   if(!output.isConnected)return;
   saveScanCheckpoint({...scanCheckpoint,structureRequestId:null});
   if(isModelLaneQuarantine(error))showModelLaneAlert();
   if(drawerNotice)drawerNotice.textContent=error.message;
   throw error;
  }finally{
   finished=true;
   clearInterval(timer);
   if(status.isConnected)el('epicReviewProgress').hidden=true;
  }
 }
 function renderStructure({structure,revision,approved,delivered=false,runStats}){
  const reopenReview=el('wpEpicPlanDrawer')?.open;
  output.innerHTML=epicStructureMarkup(structure,approvedEpics,sourceLabel,runStats);
  structureLoaded=true;
  supplemental.innerHTML='';
  addPanelDivider(el('wpStructureQueue'),'wpQueueDivider','Resize Epic queue',25,55,epicQueueWidth,width=>{
   epicQueueWidth=width;
   output.style.setProperty('--wp-queue-share',width/100);
  });
  bindEpicStructureView(project,output,epicStructureEntries(structure.groups,approvedEpics));
  const drawer=el('wpEpicPlanDrawer'),delivery=el('wpEpicDeliveryDialog'),notice=el('epicStructureStatus');
  const mergeTab=el('wpMergeTab'),issuesTab=el('wpIssuesTab'),reviewNotice=el('wpEpicPlanReviewStatus');
  const preview=el('dryRunEpicStructure'),sync=el('applyEpicStructure'),deliveryPreview=el('wpDeliveryPreview');
  const mergeSteps=[...drawer.querySelectorAll('[data-merge-step]')];
  let mergeStep=0;
  if(mergeSteps.length>1){
   const back=el('wpMergeBack'),next=el('wpMergeSkip'),progress=el('wpMergeStep');
   function selectMergeStep(index){
    mergeStep=index;
    mergeSteps.forEach((step,i)=>{step.hidden=i!==index;});
    back.disabled=index===0;
    next.disabled=index===mergeSteps.length-1;
    progress.textContent='Decision '+(index+1)+' of '+mergeSteps.length;
   }
   back.onclick=()=>selectMergeStep(mergeStep-1);
   next.onclick=()=>selectMergeStep(mergeStep+1);
  }
  const hasConflicts=epicStructureBlocked(structure);
  const pendingDecisions=structure.comparisons.some(epicMergeNeedsDecision);
  const defaultReviewTab=hasConflicts&&!pendingDecisions?'issues':'merges';
  function showReviewTab(tab){
   for(const [key,button,panel] of [['merges',mergeTab,'wpEpicMerges'],['issues',issuesTab,'wpEpicIssues']]){
    button.setAttribute('aria-pressed',String(key===tab));
    el(panel).hidden=key!==tab;
   }
   el('wpReviewFooter').hidden=tab!=='issues';
   planningSession(project,'epic-review-tab',tab);
  }
  mergeTab.onclick=()=>showReviewTab('merges');
  issuesTab.onclick=()=>showReviewTab('issues');
  const issueFilter=el('wpIssueFilter');
  if(issueFilter)issueFilter.onchange=()=>{
   for(const group of drawer.querySelectorAll('[data-issue-group]')){
    for(const card of group.querySelectorAll('[data-category]'))card.hidden=issueFilter.value!=='all'&&card.dataset.category!==issueFilter.value;
    for(const documentGroup of group.querySelectorAll('.reviewIssueGroup')){
     const count=documentGroup.querySelectorAll('[data-category]:not([hidden])').length;
     documentGroup.hidden=count===0;
     documentGroup.querySelector('[data-visible-count]').textContent=count;
    }
    group.hidden=!group.querySelector('[data-category]:not([hidden])');
   }
  };
  reviewPlanButton.onclick=()=>{
   showReviewTab(defaultReviewTab);
   drawer.showModal();
  };
  if(reopenReview){
   const lastTab=planningSession(project,'epic-review-tab');
   showReviewTab(lastTab==='issues'?'issues':defaultReviewTab);
   drawer.showModal();
  }
  function showAction(stage){
   const reviewing=stage==='review',readyForStories=stage==='stories';
   const preparing=reviewing&&(structure.preparationRequired||(!structure.prepared&&!hasConflicts));
   structureActionBlocked=reviewing&&!structure.preparationRequired&&(hasConflicts||!structure.groups.length);
   reviewButton.textContent=readyForStories?'Generate User Stories':preparing?'Prepare Epic Structure':reviewing&&!structure.prepared?'Generate Epic Proposal':'Approve Epics';
   reviewButton.onclick=readyForStories?generateUserStories:preparing?()=>runReviewAction('Preparing Epic structure…',()=>planEpicStructure({force:true,refreshRegistry:false,prepare:true})):reviewing?approveDraft:()=>delivery.showModal();
   reviewButton.title=reviewing&&!structure.preparationRequired&&hasConflicts?'Open Review Epic Plan to see the issues blocking approval.':
    stage==='preview'||stage==='send'?'Continue to OpenProject delivery.':'';
   preview.hidden=stage!=='preview';
   sync.hidden=stage!=='send';
   notice.textContent=stage==='preview'?'Check the proposed OpenProject changes before sending.':
    stage==='send'?'Review these changes before sending the Epics to OpenProject.':'';
   updateReviewButtons();
  }
  function approveDraft(){return runReviewAction('Approving Epics…',async()=>{
   await api(base+'approve-epic-structure',{revision});
   planningSession(project,'approved-structure',revision);
   if(!output.isConnected)return;
   showAction('preview');
   delivery.showModal();
   status.textContent='';
  });}
  const deliveredHere=planningSession(project,'delivered-structure')===revision;
  const readyForStories=(delivered||deliveredHere)&&structure.groups.length>0&&
   epicStructureEntries(structure.groups,approvedEpics).slice(0,structure.groups.length).every(entry=>entry.epic);
  const approvedHere=!hasConflicts&&planningSession(project,'approved-structure')===revision;
  const reviewed=approved??approvedHere;
  if(structure.preparationRequired)el('reviewGateTitle').textContent='Ready to prepare';
  if(reviewed)el('reviewGateTitle').textContent='Epic plan approved';
  showAction(reviewed&&readyForStories?'stories':reviewed?'preview':'review');
  function action(button,notice,message,run){
   button.onclick=()=>runReviewAction(message,async()=>{
    button.disabled=true;
    notice.textContent=message;
    try{await run();}
    catch(error){notice.textContent=error.message;status.textContent='';}
    finally{button.disabled=false;}
   });
  }
  for(const input of drawer.querySelectorAll('.wpMergeActions textarea'))input.oninput=()=>{
   for(const button of input.closest('.wpMergeActions').querySelectorAll('[data-epic-decision]'))button.disabled=!input.value.trim();
  };
  for(const button of drawer.querySelectorAll('[data-epic-decision]')){
   const feedback=button.closest('.wpMergeActions').querySelector('[data-merge-feedback]');
   action(button,feedback,'Saving your merge decision…',async()=>{
    const {leftKey,rightKey,scopeHash}=structure.comparisons[Number(button.dataset.pair)];
    const input=el('epicPairReason'+button.dataset.pair);
    const reason=input.value.trim();
    if(!reason){input.focus();throw Error('Enter a reason for the decision.');}
    await api(base+'decide-epic-merge',{revision,leftKey,rightKey,scopeHash,decision:button.dataset.epicDecision,reason});
    await planEpicStructure({refreshRegistry:false});
   });
  }
  function regenerate(){return runReviewAction('Generating Epic proposal…',async()=>{
   if(drawer.open)reviewNotice.textContent='Regenerating Epics…';
   try{await planEpicStructure({force:true,fullReplan:true});}
   catch(error){
    if(drawer.open)reviewNotice.textContent=error.message;
    throw error;
   }
  });}
  regenerateButton.onclick=regenerate;
  regenerateButton.textContent='Full Replan';
  regenerateButton.title='Rebuild the Epic blueprint and recheck all planning stages.';
  const autoResolve=el('reviewAutoResolve');
  const feedbackRequired=false;
  if(autoResolve&&feedbackRequired)drawer.addEventListener('input',event=>{
   if(event.target.matches('[data-issue-feedback]'))
    autoResolve.disabled=![...drawer.querySelectorAll('[data-issue-feedback]')].some(input=>input.value.trim());
  });
  if(autoResolve)autoResolve.onclick=()=>runReviewAction('Applying feedback and drafting assumptions…',async()=>{
   const issues=[...drawer.querySelectorAll('[data-issue-feedback]')].map(input=>{
    const issue=input.closest('.reviewIssue');
    const finding=issue.querySelector('[data-issue-input]').textContent;
    const excerpt=issue.querySelector('.issueEvidence blockquote span')?.textContent;
    return {findingId:issue.dataset.findingId,finding:[finding,excerpt].filter(Boolean).join(' · ').slice(0,2000),feedback:input.value.trim()};
   }).filter(issue=>!feedbackRequired||issue.feedback);
   if(!issues.length)return;
   reviewNotice.textContent=feedbackRequired?'Applying feedback…':'Applying feedback and drafting assumptions…';
   try{
    await planEpicStructure({refreshRegistry:false,resolution:{revision,issues}});
    const updatedNotice=el('wpEpicPlanReviewStatus');
    if(updatedNotice&&!updatedNotice.textContent)updatedNotice.textContent='Review input saved. Select Prepare Epic Structure on the main screen.';
   }catch(error){
    reviewNotice.textContent=error.message;
    throw error;
   }
  });
  on('reviewOpenDocumentation',()=>{location.hash=dest(project,'Documentation');});
  const synchronize=async dryRun=>{
   const response=await api(base+'sync-epic-structure',{revision,dryRun,key:crypto.randomUUID()});
   return resolveN8nResult(project.id,response,n8nProgress(status,'Synchronizing approved Epics…'),()=>output.isConnected);
  };
  action(preview,notice,'Checking OpenProject delivery…',async()=>{
   const run=await synchronize(true);
   const labels={CREATE:'Create',REUSE:'Reuse',UPDATE:'Update'};
   deliveryPreview.innerHTML='<ul>'+run.actions.map(item=>{
    const name=structure.groups.find(group=>group.key===item.key)?.title??'Epic';
    return '<li><strong>'+esc(labels[item.operation]??item.operation)+'</strong> '+esc(name)+'</li>';
   }).join('')+'</ul>';
   deliveryPreview.hidden=false;
   showAction('send');
   status.textContent='OpenProject preview ready.';
  });
  action(sync,notice,'Sending Epics to OpenProject…',async()=>{
   await synchronize(false);
   if(!output.isConnected)return;
   planningSession(project,'delivered-structure',revision);
   const message='Epics delivered to OpenProject.';
   await route();
   if(current?.id===project.id&&el('epicReviewStatus'))el('epicReviewStatus').textContent=message;
  });
 }
 async function scanAndRefresh(){
  if(project.epicStructure&&scanCheckpoint?.phase==='structure')return planEpicStructure(scanCheckpoint);
  const scanned=await scan();
  if(!output.isConnected)return;
  if(scanned.quarantined){
   showScanPause();
   if(!project.epicStructure)await load();
   return;
  }
  let outlineWarning;
  if(scanned.completed.length){
   ({scanComplete,outlineWarning}=await api(base+'record-epic-scan',{
    sourceIds:scanned.sources,completed:scanned.completed.length,epoch,scanReset,
   }));
  }
  saveScanCheckpoint(null);
  project.epicScanComplete=scanComplete;
  showScanIssues(scanned);
  if(project.epicStructure){
   if(scanned.completed.length)return planEpicStructure();
   status.textContent=scanned.sources.length?'Epic proposal generation needs a successful document scan.':
    'Approve and export documentation before generating Epic proposals.';
   return;
  }
  const rows=await load();
  status.textContent=scanned.sources.length?
   'Scan finished. '+rows.length+' saved initiative reviews.'+
    (outlineWarning?' Outline organization: '+outlineWarning:''):
   'Approve and export documentation before scanning.';
 }
 on('regenerateEpics',async()=>{
  if(!await confirmWorkspaceAction('Regenerate Epic reviews for '+project.name+'?', 'This clears the existing reviews, decisions and clarification replies. Approved documentation will be used to generate new reviews.', 'Clear and regenerate'))return;
  return runReviewAction('Clearing Epic Review…',async()=>{
   const reset=await api(base+'clear-epic-reviews',{epoch,scanReset});
   saveScanCheckpoint(null);
   project.epicScanReset=scanReset=reset.scanReset;
   project.epicScanComplete=scanComplete=false;
   draftBatch=null;
   selection=undefined;
   activeFilter='all';
   queryText='';
   collapsedCategories.clear();
   await load();
   if(output.isConnected)await scanAndRefresh();
  });
 });
 function showDraftBatch(batch){
  if(batch.running){
   status.textContent=batch.current?'Drafting Epic '+(batch.completed+batch.failed+1)+' of '+batch.total+
    ' · '+batch.current:'Finding Epics to draft…';
   return;
  }
  const remaining=batch.total-batch.completed-batch.failed;
  if(batch.blocked){
   showModelLaneAlert();
   status.textContent='Auto-completion paused. '+batch.completed+' Epic drafts completed, '+remaining+
    ' remaining.'+(batch.failed?' '+batch.failed+' failed before the pause.':'')+' '+modelPause;
   return;
  }
  status.textContent=(batch.total===0?'No Epic drafts need completion.':batch.completed+' Epic drafts completed.')+
   (batch.failed?' '+batch.failed+' failed. Latest failure: '+batch.lastFailure:'')+
   (batch.error?' '+batch.error:'');
 }
 async function refreshDraftBatch(){
  if(!status.isConnected)return;
  const wasRunning=draftBatch?.running;
  try{
   draftBatch=await api(base+'epic-draft-status');
   if(!status.isConnected)return;
   if(draftBatch?.running||draftBatch&&wasRunning||draftBatch&&!scanCheckpoint&&!reviewBusy)
    showDraftBatch(draftBatch);
   draftStatusPending=false;
   draftStatusUnavailable=false;
   updateReviewButtons();
   if(draftBatch?.running)setTimeout(refreshDraftBatch,1200);
   else if(wasRunning)await load().catch(error=>{status.textContent+=' Could not reload Epic reviews: '+error.message;});
  }catch(error){
   if(!status.isConnected)return;
   if(draftBatch?.running){
    status.textContent='Reconnecting to Epic auto-completion…';
    setTimeout(refreshDraftBatch,2000);
    return;
   }
   draftStatusPending=false;
   draftStatusUnavailable=true;
   updateReviewButtons();
  }
 }
 function autoCompleteEpics(){return runReviewAction('Finding Epics to draft…',async()=>{
  if(!scanComplete)return;
  draftStatusPending=true;
  updateReviewButtons();
  try{
   draftBatch=await api(base+'epic-draft-batch',{epoch});
   if(status.isConnected)showDraftBatch(draftBatch);
  }finally{
   void refreshDraftBatch();
  }
 });}
 function approveAllEpics(){return runReviewAction('Finding Epics ready for approval…',async()=>{
  if(!scanComplete)return;
  reviewRows=await api(base+'epic-proposals');
  const ready=pendingEpics(reviewRows);
  if(!ready.every(readyForApproval)){
   status.textContent='Some Epics are still awaiting delivery or review.';
   await load();
   return;
  }
  const result=await processRows(ready,'Approving Epic',async row=>{
   const epicId=await deliverReadyEpic(row);
   await api(base+'approve-epic',{epicId,epoch});
  });
  if(result.completed&&status.isConnected)await route();
  const reviewStatus=el('epicReviewStatus');
  if(reviewStatus&&current?.id===project.id)reviewStatus.textContent=(ready.length?
   result.completed+' Epics approved.':'No Epics are ready for approval.')+failureNote(result);
  if(!result.completed)await load();
 });}
 let storyBatch=planningSession(project,'story-batch');
 function generateUserStories(){return runReviewAction('Checking approved Epics…',async()=>{
  const batch=storyBatch??{epics:approvedEpics.map(epic=>({id:epic.id,key:crypto.randomUUID()})),
   index:0,generated:0,existing:0,failures:[]};
  storyBatch=batch;
  planningSession(project,'story-batch',batch);
  while(batch.index<batch.epics.length&&status.isConnected){
   const task=batch.epics[batch.index],epic=approvedEpics.find(row=>row.id===task.id);
   status.textContent='Generating user stories · Epic '+(batch.index+1)+' of '+batch.epics.length+'…';
   try{
    if(!epic)throw Error('The Epic is no longer approved.');
    const plan=await api('planning/'+project.id+'/'+epic.id);
    if(!status.isConnected)return;
    if(plan&&!task.started)batch.existing++;
    else{
     if(!plan){
      task.started=true;
      planningSession(project,'story-batch',batch);
      await requestStoryPlan(project,epic.id,null,null,task.key,status,task.key);
      if(!status.isConnected)return;
     }
     batch.generated++;
     for(const entry of mount.querySelectorAll('[data-story-epic]')){
      if(entry.dataset.storyEpic===epic.id&&entry.dataset.loaded){
       entry.lastElementChild.dispatchEvent(new Event('story-plan-refresh'));
      }
     }
    }
   }catch(error){
    if(!status.isConnected)return;
    batch.failures.push((epic?.key??task.id)+': '+error.message);
   }
   batch.index++;
   planningSession(project,'story-batch',batch);
  }
  if(!status.isConnected)return;
  status.textContent=batch.generated+' story plans drafted. '+batch.existing+' Epics already have plans.'+failureNote(batch);
  storyBatch=null;
  planningSession(project,'story-batch',null);
 });}
 bindStoryPanels();
 if(project.epicStructure){
  reviewButton.onclick=()=>runReviewAction('Reading approved documentation…',scanAndRefresh);
  if(!restoreOnly&&(scanCheckpoint?.requestKey||scanCheckpoint?.structureRequestId)){
   void runReviewAction('Resuming Epic proposal generation…',scanAndRefresh);
  }else{
   void runReviewAction('Loading saved Epic proposals…',async()=>{
    const draft=await api(base+'saved-epic-structure');
    if(!output.isConnected)return;
    if(draft)renderStructure(draft);
    if(scanCheckpoint?.phase==='structure')status.textContent='Select Generate Epic Proposal to resume planning.';
    else if(scanCheckpoint)showScanPause();
    else status.textContent=draft?'':'Generate Epic Proposal from your approved documentation.';
   }).then(()=>{if(!restoreOnly&&storyBatch&&status.isConnected)void generateUserStories();});
  }
  return;
 }
 updateReviewButtons();
 if(!restoreOnly){
  if(scanCheckpoint?.requestKey)void runReviewAction('Resuming Epic proposal generation…',scanAndRefresh);
  else if(scanCheckpoint)showScanPause();
  void refreshDraftBatch();
 }
 void load().then(rows=>{
  if(!restoreOnly&&storyBatch&&status.isConnected&&!reviewBusy)void generateUserStories();
  else if(status.textContent==='Loading the Epic draft…')status.textContent=rows.length?rows.length+' saved initiatives':'No saved initiatives';
 }).catch(error=>{status.textContent=error.message;});
}

function reconDecisions(project,mount){
 if(!project.planningLifecycle||!session?.login)return;
 const base='features/'+project.id+'/';
 const history=document.createElement('details');
 history.className='reconHistory';
 history.hidden=true;
 mount.append(history);
 let rows=[],serial=0;
 function place(){
  const cards=[...mount.querySelectorAll('[data-review-revision],[data-finding]')];
  const remaining=[];
  for(const {row,node} of rows){
   const review=row.evidence.review;
   const card=cards.find(c=>review?c.dataset.reviewRevision===review.revision&&c.dataset.reviewId===review.id:c.dataset.finding===row.finding_id);
   node.querySelector('.decisionContext').hidden=!!card;
   if(card){
    if(card.dataset.finding){card.hidden=true;card.after(node);}
    else card.append(node);
   }else remaining.push(node);
  }
  history.hidden=!remaining.length;
  const title=document.createElement('summary');
  title.textContent='Earlier findings ('+remaining.length+')';
  history.replaceChildren(title,...remaining);
 }
 async function refresh(){
  const token=++serial;
  try{
   const data=await api(base+'recon-followups');
   if(token!==serial)return;
   for(const entry of rows)entry.node.remove();
   rows=data.filter(row=>row.evidence.origin!=='architecture').map(row=>{
    const node=document.createElement('div'),result=row.result_ref,fix=row.decision==='fix';
    node.className='reconDecision';
    const heading=fix?(result?'Fix decision':'Review proposed fix'):'Documentation correction';
    node.innerHTML='<strong>'+heading+'</strong><p class="decisionContext">'+esc(row.evidence.reason||row.rationale)+'</p>';
    if(result){
     const status=document.createElement('p');
     status.textContent=result.story?'Created '+result.story.key+' · '+result.story.title+' · Pending story planning':result.state.replaceAll('_',' ');
     node.append(status);
     for(const doc of result.documents||[]){
      const artifact=Object.entries(project.content.documentation?.exports||{}).find(([,id])=>id===doc.id)?.[0];
      if(!artifact)continue;
      const button=document.createElement('button');
      button.textContent='Draft revision for '+artifact;
      button.onclick=()=>action('propose',{key:artifact,reconFollowupId:result.id},'Drafting a reviewable documentation revision');
      node.append(button);
     }
    }else{
     const form=document.createElement('form');
     const epics=project.planningEpics||[];
     const ready=epics.length&&project.publicationMode==='incremental';
     form.innerHTML=(fix?(ready?'<label>Destination Epic<select name="epicId" required><option value="">Choose an Epic</option>'+epics.map(e=>'<option value="'+esc(e.id)+'">'+esc([e.key,e.title].filter(Boolean).join(' · '))+'</option>').join('')+'</select></label><label>Corrective story title<input name="title" required maxlength="180"></label>':'<p>Enable incremental planning and select an active Epic before creating a story.</p>'):'')+
      '<label>Review notes<textarea name="notes" required maxlength="2000"></textarea></label><div><button value="approve" '+(fix&&!ready?'disabled':'')+'>'+(fix?'Approve and create story':'Approve documentation correction')+'</button><button value="reject" formnovalidate>Reject</button></div><p role="alert"></p>';
     if(form.elements.title)form.elements.title.value=row.rationale.slice(0,180);
     form.onsubmit=async event=>{
      event.preventDefault();
      const approve=event.submitter?.value==='approve',values=Object.fromEntries(new FormData(form));
      const error=form.querySelector('[role=alert]');
      if(!values.notes.trim()){error.textContent='Enter review notes.';return;}
      const change=approve&&fix?{kind:'corrective_story',epicId:values.epicId,title:values.title}:undefined;
      const buttons=form.querySelectorAll('button:not(:disabled)');
      buttons.forEach(b=>b.disabled=true);
      try{
       const saved=await api(base+'review-recon-followup',{decisionId:row.id,approve,notes:values.notes,change});
       form.textContent=saved.story?'Created '+saved.story.key:saved.state.replaceAll('_',' ');
       await refresh();
      }catch(e){error.textContent=e.message;buttons.forEach(b=>b.disabled=false);}
     };
     node.append(form);
    }
    return {row,node};
   });
   place();
  }catch(e){if(token===serial){history.hidden=false;history.textContent='Could not load finding decisions. '+e.message;}}
 }
 return {refresh,place,history};
}

function renderPlanTools(project,epicId,plan,mount,reload){
 if(!project.planningLifecycle||project.publicationMode!=='incremental')return;
 const base='features/'+project.id+'/';
 const controlFor=name=>mount.querySelector('[data-plan-control='+name+']');
 mount.insertAdjacentHTML('beforeend','<section><label>Planning feedback<textarea data-plan-control="planFeedback"></textarea></label>'+
  '<button data-plan-control="generateStoryPlan">'+(plan?'Generate revised or next batch':'Generate Stories for this Epic')+
  '</button><button data-plan-control="refreshTrackerRevisions">Refresh tracker revisions</button>'+
  (!project.epicStructure&&(project.planningEpics||[]).find(epic=>epic.id===epicId)?.developmentPlanHash?
   '<button data-plan-control="refreshDevelopmentPlan">Accept current linked development plan revision</button>':'')+
  '<p data-plan-control="planToolStatus" role="status"></p><div data-plan-control="storyChanges"></div></section>');
 const notice=controlFor('planToolStatus'),changes=controlFor('storyChanges');
 window.offerApprovedChanges?.(project.id,controlFor('planFeedback'),epicId);
 let generation;
 controlFor('refreshTrackerRevisions').onclick=async()=>{
  try{
   const result=await api(base+'refresh-tracker-revisions',{epicId});
   notice.textContent=result.updated.length?'Tracker revisions refreshed.':'Tracker revisions are current.';
  }catch(error){notice.textContent=error.message;}
 };
 if(controlFor('refreshDevelopmentPlan'))controlFor('refreshDevelopmentPlan').onclick=async()=>{
  try{
   const epic=project.planningEpics.find(row=>row.id===epicId);
   const updated=await api(base+'refresh-development-plan',{epicId,expectedHash:epic.developmentPlanHash,
    epoch:project.publicationEpoch});
   epic.developmentPlanHash=updated.hash;
   notice.textContent='Linked development plan revision accepted.';
  }catch(error){notice.textContent=error.message;}
 };
 controlFor('generateStoryPlan').onclick=async()=>{
  const control=controlFor('generateStoryPlan'),feedback=controlFor('planFeedback').value;
  const identity=JSON.stringify([epicId,plan?.id,feedback]);
  if(generation?.identity!==identity)generation={identity,key:crypto.randomUUID()};
  control.disabled=true;
  notice.textContent='Generating from the linked development plan…';
  try{
   await requestStoryPlan(project,epicId,plan?.id??null,feedback,generation.key,notice);
   await reload();
  }catch(error){notice.textContent=error.message;}
  finally{control.disabled=false;}
 };
 if(!plan?.items.some(item=>item.state==='created'))return;
 const options=plan.items.filter(item=>item.state==='created').map(item=>'<option value="'+esc(item.key)+'">'+esc(item.key)+' '+esc(item.title)+'</option>').join('');
 changes.innerHTML='<form data-plan-control="storyChangeForm"><h3>Propose a change to a created story</h3>'+
  '<label>Change<select name="kind"><option>rename</option><option>cancel</option><option>split</option><option>merge</option></select></label>'+
  '<label>Target story<select name="targetKey">'+options+'</select></label>'+
  '<label>Source story for merge<select name="sourceKey"><option value="">Select a story</option>'+options+'</select></label>'+
  '<label>New title for rename or merge<input name="title" maxlength="180"></label>'+
  '<label>Closed tracker status ID for cancel, split or merge<input name="statusId" type="number" min="1"></label>'+
  '<label>Split replacements, one per line as title | statement<textarea name="replacementText"></textarea></label>'+
  '<label>Rationale<textarea name="rationale" required maxlength="2000"></textarea></label><button>Submit change proposal</button></form>'+
  '<div data-plan-control="storyChangeQueue"></div>';
 async function load(){
  const rows=await api(base+'story-changes',{epicId});
  const output=controlFor('storyChangeQueue');
  if(!output?.isConnected)return;
  output.innerHTML=rows.map((row,i)=>'<article><h4>'+esc(row.kind)+' · '+esc(row.status)+'</h4>'+
   '<p>'+esc(row.rationale)+'</p><pre>'+esc(JSON.stringify(row.effects,null,2))+'</pre>'+
   (row.status==='proposed'?'<button data-change="'+i+'" data-approved="true">Approve exact change</button>'+
   '<button data-change="'+i+'" data-approved="false">Reject change</button>':
    row.status==='approved'?'<button data-change="'+i+'" data-withdraw="true">Withdraw unsent change</button>':'')+'</article>').join('');
  output.querySelectorAll('[data-change]').forEach(control=>control.onclick=async()=>{
   const row=rows[Number(control.dataset.change)];
   control.disabled=true;
   try{
    await api(base+(control.dataset.withdraw==='true'?'withdraw-change':'decide-change'),{epicId,id:row.id,effectsHash:row.effectsHash,
     approve:control.dataset.approved==='true',epoch:project.publicationEpoch});
    await load();
   }catch(error){notice.textContent=error.message;}
   finally{control.disabled=false;}
  });
 }
 controlFor('storyChangeForm').onsubmit=async event=>{
  event.preventDefault();
  const data=Object.fromEntries(new FormData(event.currentTarget));
  const {replacementText,...proposal}=data;
  const replacements=replacementText.split(/\r?\n/).filter(line=>line.trim()).map(line=>{
   const [title,...statement]=line.split('|');
   return {title,statement:statement.join('|')};
  });
  try{
   await api(base+'propose-change',{...proposal,statusId:Number(data.statusId),replacements,epicId,
    key:crypto.randomUUID(),epoch:project.publicationEpoch});
   await load();
  }catch(error){notice.textContent=error.message;}
 };
 void load().catch(error=>{notice.textContent=error.message;});
}

function epicStoryPanel(epic,label='Stories'){
 return '<details class="wpEpicStories" data-story-epic="'+esc(epic.id)+'"><summary>'+esc(label)+
  '</summary><div aria-live="polite"></div></details>';
}

function bindEpicStoryPanels(project,mount){
 for(const entry of mount.querySelectorAll('[data-story-epic]')){
  const epic=project.planningEpics.find(row=>row.id===entry.dataset.storyEpic);
  entry.addEventListener('toggle',()=>{
   if(!entry.isConnected)return;
   planningSession(project,'stories:'+epic.id,entry.open);
   if(!entry.open||entry.dataset.loaded)return;
   entry.dataset.loaded='true';
   renderStoryPlanReview(project,epic,entry.lastElementChild);
  });
  entry.open=planningSession(project,'stories:'+epic.id)===true;
 }
}

async function requestStoryPlan(project,epicId,basePlanId,feedback,key,notice,n8nRequestId=crypto.randomUUID()){
 const result=await api('features/'+project.id+'/generate-plan',
  {epicId,basePlanId,feedback,key,n8nRequestId});
 return resolveN8nResult(project.id,result,n8nProgress(notice,'Generating story plan…'),()=>notice.isConnected);
}

async function planningReviewRequest(id,input){
 const response=await fetch('/planning/api/runs/'+id+(input?'/review':''),input?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:{});
 const data=await response.json();if(!response.ok)throw Error(data.error||'Story review failed');return data;
}
function bindEpicStoryApproval(epic,root,run,canReview,approved,reload){
 const button=root.closest('[data-structure-epic]')?.querySelector('[data-approve-epic-stories]');
 if(!button)return;
 const pending=run.output.stories.filter(s=>!approved(s));
 button.disabled=!canReview||!pending.length;
 button.title=pending.length?'Approve all remaining stories in this Epic':'All stories in this Epic are approved';
 button.onclick=()=>{
  if(button.disabled)return;
  const uncertainty=[...(run.output.uncertainty||[]),...pending.flatMap(s=>s.uncertainty||[])];
  const needsConsent=uncertainty.some(u=>u.approvalRequired),dialog=document.createElement('dialog');
  dialog.className='wpStoryEditDialog';dialog.setAttribute('aria-labelledby','wpApproveEpicTitle'+epic.id);
  dialog.innerHTML='<form><h3 id="wpApproveEpicTitle'+esc(epic.id)+'">Approve Stories in this Epic</h3><p><strong>'+esc(epic.title)+'</strong></p><p>Approve all '+pending.length+' pending stories in this Epic. Already approved stories will be kept.</p>'+
   (uncertainty.length?'<details><summary>Assumptions and uncertainties ('+uncertainty.length+')</summary><ul>'+uncertainty.map(u=>'<li>'+esc(u.issue)+(u.approvalRequired?' — acceptance required':'')+'</li>').join('')+'</ul></details>':'')+
   (needsConsent?'<label><input class="check" type="checkbox" name="acceptUncertainty"> I accept the listed assumptions and uncertainties for these stories.</label>':'')+
   '<p>'+esc(root.querySelector('[data-publication-notice]')?.textContent||'Automation remains stopped.')+'</p><p data-epic-approval-status role="status"></p><div class="wpControlRow"><button type="button" data-cancel>Cancel</button><button type="submit" class="primary"'+(needsConsent?' disabled':'')+'>Approve '+pending.length+' stories</button></div></form>';
  root.append(dialog);dialog.showModal();
  const form=dialog.querySelector('form'),submit=form.querySelector('[type=submit]'),cancel=form.querySelector('[data-cancel]'),consent=form.elements.acceptUncertainty;
  let busy=false;
  dialog.oncancel=event=>{if(busy)event.preventDefault();};
  dialog.onclose=()=>dialog.remove();cancel.onclick=()=>dialog.close();
  if(consent)consent.onchange=()=>{submit.disabled=!consent.checked;};
  form.onsubmit=async event=>{
   event.preventDefault();if(busy||needsConsent&&!consent.checked)return;
   busy=true;button.disabled=submit.disabled=cancel.disabled=true;if(consent)consent.disabled=true;
   try{await planningReviewRequest(run.id,{action:'approve',revision:run.revision,storyIds:pending.map(s=>s.id),acceptUncertainty:consent?.checked===true});busy=false;dialog.close();await reload();}
   catch(error){busy=false;form.querySelector('[data-epic-approval-status]').textContent=error.message+' Close and reload this Epic before trying again.';cancel.disabled=false;cancel.textContent='Close';button.disabled=!canReview;}
  };
 };
}

function renderNativeStoryReview(project,epic,root,onPlan){
 const saved=project.savedPlanningReview.plans.find(p=>p.epic_id===epic.id);
 if(!saved){root.textContent='This Epic has no saved story plan.';onPlan(null);return;}
 async function load(){
  const approveEpic=root.closest('[data-structure-epic]')?.querySelector('[data-approve-epic-stories]');if(approveEpic)approveEpic.disabled=true;
  root.textContent='Loading the current story plan…';
  try{
   const run=await planningReviewRequest(saved.id);if(!root.isConnected)return;
   Object.assign(saved,run);
   const summary=el('epicReviewStatus');if(summary)summary.textContent=savedStoryReviewSummary(project.savedPlanningReview);
   updateSavedStoryReviewActions(project);
   const approved=story=>run.approval?.revision===run.revision||run.approval?.planRevision===run.revision&&Boolean(run.approval.items?.[story.id]);
   const canReview=run.output.pipeline!=='work-first-v1'&&Boolean(session?.login)&&!run.stale&&run.state==='complete';
   const plan={id:run.id,items:run.output.stories.map(s=>({key:s.id,title:s.title,state:approved(s)?'approved':'pending'}))};
   const uncertainty=[...(run.output.uncertainty||[]),...run.output.stories.flatMap(s=>s.uncertainty||[])];
   root.innerHTML='<p class="wpStoryReviewSummary">'+plan.items.filter(s=>s.state==='approved').length+' of '+plan.items.length+' stories approved · <span data-publication-notice>'+esc(planningPublicationNotice(project))+'</span></p>'+
    (run.stale?'<p role="alert">Approved documentation or Epics changed. This plan must be regenerated before review.</p>':'')+
    (!session?.login?'<p>Sign in to edit or approve stories.</p>':'')+
    '<form data-native-story-review><div class="wpStoryFilters"><input type="search" data-plan-control="wpStorySearch" aria-label="Search Stories" placeholder="Search Stories"><select data-plan-control="wpStoryState" aria-label="Story State"><option value="">All States</option><option value="pending">Pending</option><option value="approved">Approved</option></select></div>'+
    '<div class="scroll"><table><thead><tr><th>Story</th><th>State</th><th>Review</th></tr></thead><tbody>'+run.output.stories.map((story,i)=>{
     const done=approved(story),uncertainties=[...(run.output.uncertainty||[]),...(story.uncertainty||[])];
     return '<tr data-story-key="'+esc(story.id)+'" data-state="'+(done?'approved':'pending')+'"><td><details><summary><span class="wpStoryNumber">US '+String(i+1).padStart(2,'0')+'</span>'+esc(story.title)+'</summary><p>'+esc(story.outcome)+'</p>'+
      (story.dependencies?.length?'<p>Depends on '+story.dependencies.map(esc).join(', ')+'</p>':'')+
      (uncertainties.length?'<details><summary>Assumptions and uncertainties ('+uncertainties.length+')</summary><ul>'+uncertainties.map(u=>'<li>'+esc(u.issue)+(u.approvalRequired?' — explicit acceptance required':'')+'</li>').join('')+'</ul></details>':'')+
      '<details><summary>Source references</summary><ul>'+story.references.map(ref=>{const section=run.snapshot.sections.find(s=>s.sectionId===ref.sectionId),source=run.snapshot.sources.find(s=>s.id===section?.sourceId);return '<li>'+esc(source?.title||ref.sectionId)+(section?' · '+esc(section.sectionId):'')+'</li>';}).join('')+'</ul></details>'+
      (canReview&&!run.receipts?.length?'<button type="button" data-edit-story="'+esc(story.id)+'">Edit story</button>':'')+'</details></td><td>'+(done?'Approved':'Pending')+'</td><td>'+
      (canReview&&!done?'<label><input class="check" type="checkbox" name="select" value="'+esc(story.id)+'"> Approve this story</label>':done?'Decision recorded':'Review unavailable')+'</td></tr>';
    }).join('')+'</tbody></table></div>'+
    (canReview?'<div class="wpStoryApprovalActions">'+(uncertainty.some(u=>u.approvalRequired)?'<label><input type="checkbox" class="check" name="acceptUncertainty"> I accept the listed assumptions and uncertainties for the selected stories and this plan.</label>':'')+'<button class="primary" type="submit" disabled>Approve selected stories</button></div>':'')+
    '<p data-review-status role="status"></p></form>'+
    '<dialog class="wpStoryEditDialog" aria-labelledby="wpStoryEditTitle'+esc(epic.id)+'"><form data-story-edit><h3 id="wpStoryEditTitle'+esc(epic.id)+'">Edit user story</h3><p>Saving clears approvals for this story plan so the updated content can be reviewed.</p><label>Title<input name="title" required maxlength="255"></label><label>Outcome<textarea name="outcome" required rows="5"></textarea></label><p data-edit-status role="status"></p><div class="wpControlRow"><button type="button" data-cancel-edit>Cancel</button><button type="submit" class="primary">Save story</button></div></form></dialog>';
   const form=root.querySelector('[data-native-story-review]'),search=form.querySelector('input[type=search]'),state=form.querySelector('select');
   const filter=()=>{for(const row of form.querySelectorAll('[data-story-key]')){row.hidden=Boolean(state.value&&row.dataset.state!==state.value||!row.textContent.toLowerCase().includes(search.value.trim().toLowerCase()));if(row.hidden){const checkbox=row.querySelector('[name=select]');if(checkbox)checkbox.checked=false;}}update();};
   const update=()=>{const button=form.querySelector('button[type=submit]');if(button){const n=form.querySelectorAll('[name=select]:checked').length;button.disabled=!n;button.textContent=n?'Approve selected ('+n+')':'Approve selected stories';}};
   search.oninput=state.onchange=filter;form.onchange=update;
   form.onsubmit=async event=>{event.preventDefault();if(!canReview)return;const button=form.querySelector('button[type=submit]');button.disabled=true;
    try{await planningReviewRequest(run.id,{action:'approve',revision:run.revision,storyIds:[...form.querySelectorAll('[name=select]:checked')].map(x=>x.value),acceptUncertainty:form.elements.acceptUncertainty?.checked===true});await load();}
    catch(error){form.querySelector('[data-review-status]').textContent=error.message;update();}
   };
   const dialog=root.querySelector('dialog'),edit=dialog.querySelector('form');let editing;
   edit.querySelector('[data-cancel-edit]').onclick=()=>dialog.close();
   for(const button of root.querySelectorAll('[data-edit-story]'))button.onclick=()=>{editing=button.dataset.editStory;const story=run.output.stories.find(s=>s.id===editing);edit.elements.title.value=story.title;edit.elements.outcome.value=story.outcome;edit.querySelector('[data-edit-status]').textContent='';dialog.showModal();};
   edit.onsubmit=async event=>{event.preventDefault();const button=edit.querySelector('button[type=submit]');button.disabled=true;try{await planningReviewRequest(run.id,{action:'edit',revision:run.revision,storyId:editing,title:edit.elements.title.value.trim(),outcome:edit.elements.outcome.value.trim()});dialog.close();await load();}catch(error){edit.querySelector('[data-edit-status]').textContent=error.message;button.disabled=false;}};
   bindEpicStoryApproval(epic,root,run,canReview,approved,load);
   onPlan(plan);
  }catch(error){if(!root.isConnected)return;root.textContent=error.message;const retry=document.createElement('button');retry.type='button';retry.textContent='Reload story plan';retry.onclick=load;root.append(retry);onPlan(null,error);}
 }
 load();
}

function renderStoryPlanReview(project,epic,root,onPlan=()=>{}){
 if(project.savedPlanningReview)return renderNativeStoryReview(project,epic,root,onPlan);
 const controlFor=name=>root.querySelector('[data-plan-control='+name+']');
 let sequence=0;
 let pendingApproval;
 async function load(){
  const seq=++sequence;
  const path='planning/'+project.id+'/'+epic.id;
  root.textContent='Loading the current plan…';
  try{
   const saved=project.savedPlanningReview?.plans.find(item=>item.epic_id===epic.id);
   const plan=saved?{id:saved.id,version:1,needs_review:false,reviewOnly:true,items:saved.output.stories.map(story=>({key:story.id,title:story.title,statement:story.outcome,state:saved.approval?'approved':'pending',dependsOn:story.dependencies||[],readiness:'ready'})),intents:[],relations:[]}:await api(path);
   if(seq!==sequence||!root.isConnected)return;
   if(!plan){onPlan(null);root.textContent='This Epic has no plan for review.';renderPlanTools(project,epic.id,null,root,load);return;}
   root.innerHTML='<h3>Plan version '+esc(plan.version)+'</h3>'+
    (plan.needs_review?'<p>Approved requirements changed. Regenerate this story plan before approval.</p>':'')+'<form data-plan-control="storyPlanApproval"><div class="wpStoryFilters"><input data-plan-control="wpStorySearch" type="search" aria-label="Search Stories" placeholder="Search Stories"><select data-plan-control="wpStoryState" aria-label="Story State"><option value="">All States</option><option value="pending">Pending</option><option value="blocked">Blocked</option><option value="approved">Approved</option><option value="created">Created</option></select></div><div class="scroll"><table><thead><tr><th>Story</th><th>State</th><th>Review</th></tr></thead><tbody>'+plan.items.map((item,storyIndex)=>{
    const editable=!plan.reviewOnly&&!plan.needs_review&&['pending','blocked'].includes(item.state);
    const intent=plan.intents.find(row=>row.story_key===item.key);
    const dependencies=item.dependsOn.length?'<p>Depends on '+item.dependsOn.map(esc).join(', ')+'</p>':'';
    return '<tr data-story-key="'+esc(item.key)+'" data-state="'+esc(item.state)+'"><td><details><summary><span class="wpStoryNumber">US '+String(storyIndex+1).padStart(2,'0')+'</span>'+esc(item.title)+'</summary><p>'+esc(item.statement)+'</p>'+dependencies+(item.missingInfo?'<p>Missing information: '+esc(item.missingInfo)+'</p>':'')+'</details></td><td>'+
      '<p>'+esc(item.key)+' · '+esc(planningLabel(item.state))+(intent?' · Tracker Delivery '+esc(planningLabel(intent.state)):'')+
      (item.trackerWorkPackageId?' · OpenProject #'+esc(item.trackerWorkPackageId):'')+'</p></td><td>'+
      (editable?'<label><input type="checkbox" name="select"> Approve this story</label>'+
       (dependencies?'<label><input type="checkbox" name="dependencyOverride"> Approve without unselected prerequisites</label>':'')+
       (item.readiness==='blocked'?'<label><input type="checkbox" name="blockedOverride"> Approve despite missing information</label>':'')+
       (dependencies||item.readiness==='blocked'?'<label>Override reason<input name="reason" maxlength="2000"></label>':''):(plan.reviewOnly?'<span>Awaiting review</span>':'<span>Decision recorded</span>'))+'</td></tr>';
   }).join('')+'</tbody></table></div>'+'<button type="submit" class="primary" disabled>Approve selected stories</button>'+'<p data-plan-control="planApprovalStatus" role="status"></p></form>';
   if(plan.relations?.length)root.insertAdjacentHTML('beforeend',section('Tracker relations','<ul>'+
    plan.relations.map(relation=>'<li>'+esc(relation.storyKey)+' follows '+esc(relation.dependsOn)+' · '+esc(relation.state)+'</li>').join('')+'</ul>'));
   if(!plan.reviewOnly)renderPlanTools(project,epic.id,plan,root,load);else root.querySelector('button[type=submit]').hidden=true;
   onPlan(plan);
   const form=controlFor('storyPlanApproval');
   const stateFilter=controlFor('wpStoryState');
   function filterStories(){
    const query=controlFor('wpStorySearch').value.trim().toLowerCase();
    const state=controlFor('wpStoryState').value;
    for(const story of form.querySelectorAll('[data-story-key]')){
     story.hidden=Boolean((state&&story.dataset.state!==state)||!story.textContent.toLowerCase().includes(query));
    }
   }
   controlFor('wpStorySearch').oninput=stateFilter.onchange=filterStories;
   form.onchange=()=>{const count=form.querySelectorAll('[name=select]:checked').length;const approve=form.querySelector('button[type=submit]');approve.disabled=!count;approve.textContent=count?'Approve Selected ('+count+')':'Approve Selected Stories';};
   form.onsubmit=async event=>{
    event.preventDefault();
    const status=controlFor('planApprovalStatus');
    const selections=[...form.querySelectorAll('[data-story-key]')].filter(row=>row.querySelector('[name=select]')?.checked)
      .map(row=>({key:row.dataset.storyKey,dependencyOverride:row.querySelector('[name=dependencyOverride]')?.checked===true,
       blockedOverride:row.querySelector('[name=blockedOverride]')?.checked===true,reason:row.querySelector('[name=reason]')?.value||null}));
    if(!selections.length){status.textContent='Select at least one story.';return;}
    const fingerprint=JSON.stringify([plan.id,selections]);
    if(pendingApproval?.fingerprint!==fingerprint)
      pendingApproval={fingerprint,key:crypto.randomUUID()};
    const submit=form.querySelector('button[type=submit]');
    submit.disabled=true;
    try{
     await api(path+'/approve',{key:pendingApproval.key,planId:plan.id,epoch:plan.epoch,selections});
     if(seq===sequence&&root.isConnected)await load();
    }catch(error){status.textContent=error.message;}
    finally{submit.disabled=false;}
   };
  }catch(error){
   if(seq!==sequence||!root.isConnected)return;
   onPlan(null,error);
   root.textContent=error.message;
   const retry=document.createElement('button');
   retry.type='button';
   retry.textContent='Retry loading stories';
   retry.onclick=load;
   root.append(retry);
  }
 }
 root.addEventListener('story-plan-refresh',load);
 void load();
}

let projectStopPending=false,projectStopTimer=null,projectStopRequest=null,projectStopProject=null,projectStopState=null;
async function refreshProjectStop(){
 const projectId=current?.id;
 if(!projectId||!session?.login||projectStopPending)return;
 if(projectStopRequest?.projectId===projectId)return projectStopRequest.promise;
 clearTimeout(projectStopTimer);projectStopTimer=null;
 const request={projectId};projectStopRequest=request;
 request.promise=(async()=>{
  try{
   const state=await api('features/'+projectId+'/execution-control');
   if(current?.id===projectId&&projectStopRequest===request)projectStopState={...state,hasActiveExecution:typeof state.hasActiveExecution==='boolean'?state.hasActiveExecution:Number(state.active)>0};
  }catch{
   if(current?.id===projectId&&projectStopRequest===request)projectStopState={unavailable:true};
  }finally{
   if(current?.id===projectId&&projectStopRequest===request){
    projectStopRequest=null;renderProjectStop(false);
    
   }
  }
 })();
 return request.promise;
}
function renderProjectStop(refresh=true){
 const button=el('stopProjectExecution');if(!button)return;
 if(projectStopProject!==current?.id){
  clearTimeout(projectStopTimer);projectStopTimer=null;projectStopRequest=null;
  projectStopProject=current?.id;projectStopState=null;
 }
 button.hidden=!current;
 button.disabled=projectStopPending||!session?.login||!projectStopState?.hasActiveExecution||projectStopState?.stopping===true;
 button.textContent=projectStopPending?'Stopping...':'Stop Execution';
 button.title=projectStopPending||projectStopState?.stopping?'Stopping project execution...':
  projectStopState?.hasActiveExecution?'Stop current work once. Scheduling stays unchanged.':
  projectStopState?.unavailable||projectStopState?.unknown?'Execution status is unavailable. Retrying...':
  projectStopState?'No executions are in progress.':'Checking execution status...';
 button.onclick=async()=>{
  if(button.disabled||projectStopPending||!current)return;
  const projectId=current.id;projectStopPending=true;renderProjectStop(false);
  el('status').textContent='Stopping project execution...';
  try{
   const result=await api('features/'+projectId+'/execution-control',{action:'stop'});
   if(current?.id!==projectId)return;
   if(result.runner?.errors?.length)throw Error('Project work stopped, but some Runner jobs need attention: '+result.runner.errors.join(' '));
   el('status').textContent=result.requested||result.lifecycleOperations||result.queuedAnswers||result.runner?.cancelled?.length?
    'Project execution stopped. Saved progress is retained.':'No active execution was found for this feature.';
  }catch(error){if(current?.id===projectId)el('status').textContent=error.message;}
  finally{
   projectStopPending=false;
   if(current?.id===projectId){projectStopState=null;projectStopRequest=null;}
   renderProjectStop(false);await refreshProjectStop();
  }
 };
 if(refresh&&!projectStopPending)void refreshProjectStop();
}

function render(){
 watchModelRetries(current);
 refreshResearch?.();
 renderProjectStop();sidebar();const p=current;let b=el('body');el('crumb').textContent=p?(isIntake(p)?'New feature':p.name):'Auto-PM';
 if(p?.projectId){const parent=document.createElement('a');parent.href='#projects/'+p.projectId;parent.textContent=list.find(row=>row.id===p.id)?.projectName||'Parent project';el('crumb').prepend(parent,' / ');
 }
 el('title').textContent=screen==='New feature'?'Start a new feature':screen==='App settings'?'Application settings':screen;
 if(screen==='App settings'){renderAppSettings();return}
 if(screen==='Reports'){const mount=document.createElement("div");b.replaceChildren(mount);void window.AutoPMReports.overview(mount,api,p.id);return}
 if(!p||(isIntake(p)&&!intakeScreenAllowed(p,screen))||screen==='Chat'){if(p&&isIntake(p))el('title').textContent=p.name;renderChat(p,b);return}
 const c=p.content;
 if(screen==='Documentation'){
  b.innerHTML='<div class="dashboardLayout"><div id="dashboardContent"></div>'+
   '<aside id="dashboardActivity" aria-label="Feature progress and activity"><section>'+
   '<h2>Feature progress <span class="dashboardProgressIcon" hidden>'+progressIcon+'</span></h2>'+
   '<div class="documentationProgress" hidden><p class="documentationProgressLabel" id="documentationProgressLabel"></p>'+
   '<progress max="'+documentationStages.length+'" aria-label="Documentation stages completed"></progress></div>'+
   '<p class="dashboardPhase">Loading progress…</p>'+
   '<progress class="dashboardStageProgress" max="1" aria-label="Current stage progress"></progress><p class="dashboardCount muted"></p>'+
   '<div class="dashboardActivityHeading"><h2>Recent activity</h2><small class="dashboardConnection" role="status"></small></div>'+
   '<div class="dashboardCurrentActivity" role="status" hidden></div>'+
   '<ol aria-label="Latest project events"></ol><a href="'+dest(p,'Activity Log')+'">View activity log</a>'+
   '</section></aside></div>';
  b=el('dashboardContent');
  addPanelDivider(b,'dashboardDivider','Resize artifacts and progress',45,75,dashboardWidth,width=>{
   dashboardWidth=width;
   b.parentElement.style.setProperty('--dashboard-share',width/100);
  });
  renderDashboardActivity();
  if(p.state==='documentation'){renderDocumentation(p,b);return;}
  const items=Object.values(c.items||{});const stats=[['Status',states[p.state]],['Outline pages',c.pages.length],['Published epics',items.filter(i=>i.type===5).length],['Published stories',items.filter(i=>i.type===6).length]];
  const legacyTab=location.hash.endsWith('/documentation/research')?'Research':tab;
  b.innerHTML='<div class="metrics">'+stats.map(([k,v])=>'<div><small>'+esc(k)+'</small><strong>'+esc(v)+'</strong></div>').join('')+'</div><div class="subtabs">'+['Research','Review','Backlog'].map(t=>'<button data-panel="'+t+'" class="'+(t==='Research'?'researchTab ':'')+(t===legacyTab?'active':'')+'">'+t+'</button>').join('')+'</div><div id="panel"></div>';
  b.querySelectorAll('[data-panel]').forEach(n=>n.onclick=()=>{const selected=n.dataset.panel;history.replaceState(null,'',dest(p,'Documentation')+(selected==='Research'?'/research':''));if(selected!=='Research')tab=selected;render()});
 if(legacyTab==='Research'){renderResearch(p,el('panel'));return;}
 let panel='';
 if(tab==='Review'){
  panel=section('Review documentation in Outline','<ul>'+c.pages.map(d=>'<li>'+docLink(p,d)+'</li>').join('')+'</ul>'+
  (['review','feedback'].includes(p.state)?btn('refresh','Load current Outline revisions'):'')+
  (c.review||[]).map(d=>details(d.title+' · revision '+d.revision,'<pre>'+esc(d.text)+'</pre>')).join('')+
  (['review','feedback'].includes(p.state)?'<label for="feedback">Documentation feedback</label><select id="feedbackDoc">'+c.pages.map(d=>'<option value="'+esc(d.id)+'">'+esc(d.title)+'</option>').join('')+'</select><textarea id="feedback"></textarea><div class="row">'+btn('request','Share feedback in Outline')+(c.reviewKey?btn('approve','Approve documentation and generate backlog',true):'')+'</div>':'')+
  (c.feedback||[]).map(f=>'<p><strong>Feedback</strong> '+esc(f.text)+'</p>').join(''));
 }else if(tab==='Backlog'){
  panel=section('Epics and developer stories',(c.structure?.epics||[]).map(e=>details(e.title,e.stories.map(s=>details(s.title,'<p>'+esc(s.outcome)+'</p><p>'+esc(s.scope)+'</p><ul>'+s.criteria.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>')).join(''))).join('')+
   (c.check?.flagged||[]).map(f=>'<p>Review overlap between '+esc(f.first)+' and '+esc(f.second)+'</p>').join('')+
   (p.state==='structure_review'?btn('authorize','Approve reviewed structure and publish',true):'')+
   (['planning','publishing'].includes(p.state)?btn('resume','Resume backlog creation',true):'')+
   (!c.structure?'<p>Approve the documentation to generate the proposed epics and stories.</p>':'')+
   Object.values(c.items||{}).map(i=>'<p>'+providerLink('openproject','work_packages',i.id,'#'+i.id+' '+i.title)+'</p>').join(''));
 }
 else panel=section('Closed intake conversation',c.history.map(message).join(''));
 el('panel').innerHTML=panel;
 on('refresh',()=>action('review',{},'Reading and indexing the current Outline revisions…'));
 if(el('feedback'))window.offerApprovedChanges?.(p.id,el('feedback'));
 on('request',()=>action('feedback',{message:el('feedback').value,documentId:el('feedbackDoc').value},'Saving feedback…'));
 on('approve',()=>{tab='Backlog';action('approve',{reviewKey:c.reviewKey},'Verifying revisions, planning stories and publishing approved work…')});
 on('authorize',()=>action('authorize',{},'Publishing the reviewed structure…'));on('resume',()=>action('resume',{},'Resuming the saved plan…'));
return;}
 if(screen==='Work Packages'){
  const incremental=p.planningLifecycle&&p.publicationMode==='incremental';
  const tabs=[p.projectId?'Feature Foundation':'Project Foundation','Development Planning','OpenProject Management','Advanced Tools','Activity Log'];
  b.innerHTML='<div class="workPackagesPage"><header class="wpHeader">'+
   '<nav aria-label="Work package planning"><ol class="planningSteps">'+
   tabs.map((label,index)=>'<li><a href="#planning-step-'+(index+1)+'">'+label+'</a></li>').join('')+
   '</ol></nav></header><p id="wpPlanningProgress" role="status" hidden></p><div id="planningFlow" class="planningFlow">'+
   '<div id="planning-step-3" class="planningAnchor openProjectManagement" hidden>'+
   '<div id="openProjectStoryWorkspace"></div><details class="openProjectTrackerRecords"><summary>All OpenProject records</summary>'+
   section('OpenProject Work Packages','<div class="wpRecordsToolbar"><input id="search" type="search" aria-label="Search work packages" placeholder="Search by ID, title or status"><select id="type" aria-label="Filter by work-package type"><option>All types</option><option>Epic</option><option>User Story</option></select>'+btn('reload','Refresh')+'</div><p id="wpRecordsStatus" role="status"></p><div class="scroll" id="results"></div>')+
   '</details></div><div id="planning-step-4" class="planningAnchor" hidden>'+
   '<div id="planningAdvanced" aria-label="Advanced Tools"></div></div>'+
   '<div id="planning-step-5" class="planningAnchor" hidden><div id="wpActivityContent"></div></div></div></div>';

  const activityContent=el('wpActivityContent');
  async function loadWorkPackageActivity(){
   activityContent.innerHTML='<p role="status">Loading project events…</p>';
   const loading=activityContent.firstChild;
   try{
    const events=window.renderLiveExecutionDesk?[]:await api('features/'+p.id+'/activity');
    if(loading.isConnected)renderActivityLog(p,activityContent,events,false);
   }catch(error){
    if(loading.isConnected)loading.textContent=error.message;
   }
  }
  const flow=el('planningFlow'),advanced=el('planningAdvanced');
  window.planningSupportUI?.setup(advanced);
  if(incremental){
   const destination=p.trackerProjectId||p.planningDestination||c.openProject?.id;
   flow.insertAdjacentHTML('beforeend','<div id="planning-step-1" class="planningAnchor foundationCompactPlanning">'+
    '<div class="foundationPlanningToolbar" aria-label="Planning connection"><span class="epicState" data-tone="success" title="Incremental planning enabled">Planning enabled</span>'+
    (destination?providerLink('openproject','projects',destination,'OpenProject #'+destination+' ↗'):'<span>Destination connected</span>')+
    ((p.planningEpics||[]).some(epic=>epic.developmentPlanHash)?'<span class="foundationScopeCount">'+(p.planningEpics||[]).filter(epic=>epic.developmentPlanHash).length+' approved scope(s)</span>':'')+'</div></div>');
  }
  let planningSetupControls;
  if(p.planningSetup&&session?.admin&&p.publicationMode!=='incremental'){
   const destination=p.projectId?p.trackerProjectId:p.planningDestination;
   flow.insertAdjacentHTML('beforeend','<div id="planning-step-1" class="planningAnchor">'+
    '<div class="wpScanBar"><div><span id="planningSetupBadge" class="epicState" data-tone="'+(destination?'blue':'amber')+'">'+(destination?'Connected':'Setup needed')+
    '</span> <strong id="planningSetupHeading">'+(destination?'OpenProject #'+esc(destination)+' connected':'Connect OpenProject')+'</strong>'+
    '<p id="planningSetupStatus" role="status">'+esc(p.planningDestinationError||'')+'</p></div>'+
    '<div class="planningSetupActions"><button class="primary" id="enableEmptyPlanning" disabled>'+(destination?'Enable planning':'Verify &amp; save binding')+'</button></div></div>'+
    (destination||p.projectId?'':'<div class="wpDestinationGrid"><div class="wpSetupChoice"><label><input type="radio" name="wpSetupMode" value="link" checked> Use an Existing Project</label><label>Project name or identifier<input type="search" id="legacyProjectQuery" maxlength="160"></label><button type="button" id="legacyProjectSearch">Search</button><label>OpenProject project<select id="planningDestinationId"><option value="">Choose a project</option></select></label><button type="button" hidden id="legacyProjectMore">More projects</button>'+
     '</div><div class="wpSetupChoice"><label><input type="radio" name="wpSetupMode" value="create"> Create a Dedicated Project</label><p>'+esc(p.name)+'</p></div></div>')+'</div>');
   const enable=el('enableEmptyPlanning'),status=el('planningSetupStatus');
   let verified=p.savedPlanningSetup||(destination?{destination:{id:destination},inventoryCount:null}:null);
   let setupBusy=false,reviewBusy=false,commitReviewed=null,completed=false;
   const linkedId=()=>Number(el('planningDestinationId')?.value)||null;
   if(el('legacyProjectSearch')){
    const search=el('legacyProjectSearch'),more=el('legacyProjectMore'),options=el('planningDestinationId');
    let page=0,query='';
    async function loadOptions(reset){
     if(reset){query=el('legacyProjectQuery').value;page=0;options.length=1;updateSetup();}
     search.disabled=more.disabled=true;status.textContent='Searching OpenProject…';
     try{
      const result=await api('features/'+p.id+'/openproject-search',{query,page:page+1});
      page++;more.hidden=!result.more;
      for(const item of result.items){
       const available=item.status==='configured';
       const option=new Option(item.name+' · '+item.identifier+(available?'':' · unavailable'),String(item.id));
       option.disabled=!available;options.add(option);
      }
      status.textContent=options.length===1?'No matching projects.':'Choose a project to verify.';
     }catch(error){status.textContent=error.message;}
     finally{search.disabled=more.disabled=false;}
    }
    search.onclick=()=>loadOptions(true);
    more.onclick=()=>loadOptions(false);
   }
   const canVerify=()=>destination||b.querySelector('[name=wpSetupMode]:checked')?.value==='create'||linkedId()>0;
   const updateSetup=()=>{
    const state=planningConnectionAction({bound:!!verified,inventoryCount:verified?.inventoryCount,reviewed:!!commitReviewed,busy:setupBusy||reviewBusy,canVerify:!!canVerify()});
    enable.textContent=state.label;enable.disabled=completed||state.disabled;enable.hidden=completed||Boolean(p.projectId&&!destination);
   };
   const showSavedDestination=()=>{
    if(!verified)return;
    el('planningSetupHeading').textContent='OpenProject #'+verified.destination.id+' connected';
    el('planningSetupBadge').textContent='Connected';
    status.textContent=commitReviewed?'Selection confirmed. Enable planning above to finish setup.':verified.inventoryCount===0?'No existing work to review. Enable planning to continue with Project Foundation.':verified.inventoryCount==null?'Checking existing work before enabling planning…':'Choose what to bring forward below, then confirm your selection. Enable planning above to finish setup.';
   };
   planningSetupControls={
    inventory(result){verified={destination:{id:result.trackerProject},inventoryCount:(result.ambiguous?.length||0)+(result.verified?.length||0)+(result.excluded?.length||0)};showSavedDestination();updateSetup();},
    reviewed(handler){commitReviewed=handler;showSavedDestination();updateSetup();},
    busy(value){reviewBusy=value;updateSetup();},
    complete(){completed=true;enable.hidden=true;el('planningSetupBadge').textContent='Planning enabled';status.textContent='Setup complete. Continue with Project Foundation.';updateSetup();}
   };
   for(const field of b.querySelectorAll('[name=wpSetupMode],#planningDestinationId'))field.oninput=updateSetup;
   showSavedDestination();updateSetup();
   const invoke=async (mode,trackerProjectId)=>{
    if(setupBusy)return;setupBusy=true;updateSetup();
    status.textContent=mode==='enable-empty'?'Enabling planning…':'Verifying OpenProject…';
    try{
     const result=await api('features/'+p.id+'/planning-setup',{action:mode,trackerProjectId});
     if(result.mode==='incremental'){
      planningSetupControls.complete();planningSession(p,'tab',p.bootstrapEnabled?0:1);
      if(p.bootstrapEnabled)location.hash='#feature/'+p.id+'/foundation';
      await route();return;
     }
     verified=result;showSavedDestination();
     if(!p.content.openProject?.id)await route({savedPlanningSetup:{projectId:p.id,result}});
    }catch(error){status.textContent=error.message;}
    finally{setupBusy=false;updateSetup();}
   };
   enable.onclick=()=>{
    if(commitReviewed)return commitReviewed();
    const mode=destination?'link':b.querySelector('[name=wpSetupMode]:checked')?.value;
    return invoke(verified?'enable-empty':mode,mode==='create'?undefined:destination||linkedId());
   };
  }
  if(incremental){
   flow.insertAdjacentHTML('beforeend','<div id="planning-step-2" class="planningAnchor">'+'<div id="epicReviewMount"></div>'+'</div>');
  }else{
   flow.insertAdjacentHTML('beforeend','<div id="planning-step-2" class="planningAnchor">'+section('Approved documentation','<p class="stepWait">Connect OpenProject and enable planning to use Epic Review.</p>'+epicReviewToolbar(true))+'</div>');
   if(!session?.admin||!p.planningSetup)flow.insertAdjacentHTML('afterbegin','<div id="planning-step-1" class="planningAnchor">'+section(p.projectId?'Feature Foundation':'Project Foundation',p.projectId
    ?'<p>'+(p.trackerProjectId?'OpenProject #'+esc(p.trackerProjectId):'OpenProject is unconfigured.')+'</p>'
    :'<p class="stepWait">An administrator must set up a project destination before planning can begin.</p><button disabled title="Administrator access is required to set up planning">Set up planning</button>')+'</div>');
  }
  if(p.projectId&&!p.trackerProjectId){
   const connection=document.createElement('div');
   connection.className='opSettings';
   el('planning-step-1').append(connection);
   void renderTrackerSettings(connection,p,p.id,()=>route());
  }
  if(p.bootstrapEnabled){
   const destinationPanel=el('planning-step-1'),foundation=document.createElement('div');
   foundation.id='projectFoundation';
   foundation.setAttribute('aria-label','Project foundation planning');
   destinationPanel.classList.add('planningConnectionUnified');
   destinationPanel.append(foundation);
   void window.renderProjectBootstrap(p,foundation,{api,esc}).catch(error=>{if(foundation.isConnected)foundation.textContent=error.message;});
  }
  const steps=[...b.querySelectorAll('.planningSteps a')];
  function showStep(selected){
   b.querySelector('.workPackagesPage').classList.toggle('openProjectManagementActive',selected===steps[2]);
   for(const [index,step] of steps.entries()){
    const active=step===selected;
    step.closest('li').classList.toggle('current',active);
    if(active)step.setAttribute('aria-current','step');
    else step.removeAttribute('aria-current');
    el(step.getAttribute('href').slice(1)).hidden=!active;
   }
  }
  for(const step of steps)step.onclick=event=>{
   event.preventDefault();
   showStep(step);
   planningSession(p,'tab',steps.indexOf(step));
   if(step===steps[1]&&incremental)renderEpicReviews(p,el('epicReviewMount'));
   if(step===steps[4])void loadWorkPackageActivity();
  };
  const savedStep=steps[planningLandingStep(p,planningSession(p,'tab'))];
  showStep(savedStep);
  if(savedStep===steps[4])void loadWorkPackageActivity();
  const planningProgress=el('wpPlanningProgress');
  const canTrack=p.planningLifecycle&&session?.login;
  if(canTrack){
   const controlled=[1,2,4].map(index=>el('planning-step-'+index));
   for(const panel of controlled)panel.inert=true;
   planningProgress.hidden=false;
   const completed=planningSession(p,'reload-complete');
   planningProgress.textContent=completed??'Checking planning activity…';
   planningSession(p,'reload-complete',null);
   let planningWorkObserved=false;
   void restorePlanningProgress(p,planningProgress,()=>{
    planningWorkObserved=true;
    if(incremental)renderEpicReviews(p,el('epicReviewMount'),{restoreOnly:true});
   },async()=>{
    planningProgress.textContent='Planning activity finished. ';
    const refresh=document.createElement('button');refresh.type='button';refresh.textContent='Load updated results';
    refresh.onclick=()=>void route();planningProgress.append(refresh);
   }).then(()=>{
    if(!planningProgress.isConnected)return;
    for(const panel of controlled)panel.inert=false;
    if(planningProgress.textContent==='Checking planning activity…')planningProgress.hidden=true;
    if(incremental&&!planningWorkObserved)renderEpicReviews(p,el('epicReviewMount'));
   });
  }else if(incremental)renderEpicReviews(p,el('epicReviewMount'));
  if(window.storyExecutionUI)void window.storyExecutionUI.render(p,el('openProjectStoryWorkspace'),{api,projectTools:false,features:list});
  else mountCalculatorBlockers(p,el('openProjectStoryWorkspace'));
  window.planningSupportUI?.organize(advanced);
  if(session?.login&&session.admin&&p.publicationEpoch&&c.openProject?.id&&p.publicationMode!=='incremental'){
   const adoptionPanel=el('planning-step-1');
   adoptionPanel.insertAdjacentHTML('beforeend','<section class="adoptionPanel"><div class="adoptionHeading"><div class="adoptionHeadingText"><h2>Existing OpenProject work</h2><span>Choose which existing work carries into this plan.</span></div><div class="adoptionActions"><button type="button" id="adoptionPreview">Load existing work</button></div></div><div id="adoptionFindings"></div></section>');
   on('adoptionPreview',async()=>{
    const button=el('adoptionPreview'),output=el('adoptionFindings');
    button.disabled=true;output.textContent='Reading the tracker inventory…';
    try{
     const result=await readPlanningCheck('features/'+p.id+'/adoption-preview',button);
     if(result.mode==='incremental'){planningSetupControls?.complete();renderAdoptionComplete(output,result.trackerProject);button.closest('.adoptionHeading').hidden=true;return;}
     const target='incremental';
     const selection=renderAdoptionInventory(output,result,target,esc,session?.publicOrigins?.openproject);
     button.closest('.adoptionHeading').hidden=true;
     let decision=await readPlanningCheck('features/'+p.id+'/mode-transition',button),transitionBusy=false;
     planningSetupControls?.inventory(result);
     const displayReview=()=>{
      selection.setLocked(!!decision);
      el('adoptionReview').hidden=!!decision;
      el('adoptionCancel').hidden=!decision;
      planningSetupControls?.reviewed(decision?()=>submitDecision('commit'):null);
     };
     if(decision)for(const box of output.querySelectorAll('[data-adoption-exclude]'))box.checked=decision.excluded?.includes(Number(box.dataset.adoptionExclude))===true;
     async function submitDecision(action){
      if(transitionBusy)return;transitionBusy=true;
      const status=el('adoptionStatus'),control=action==='commit'?el('enableEmptyPlanning'):el(action==='review'?'adoptionReview':'adoptionCancel');status.hidden=false;
      control.disabled=true;selection.setLocked(true);planningSetupControls?.busy(true);
      try{
       if(!decision)decision={key:crypto.randomUUID(),target,epoch:result.epoch,previewHash:result.previewHash,
        excluded:[...output.querySelectorAll('[data-adoption-exclude]:checked')].map(box=>Number(box.dataset.adoptionExclude))};
       const updated=await api('features/'+p.id+'/mode-transition',{...decision,action});
       if(updated.state==='committed'){
        p.publicationMode=updated.mode;p.publicationEpoch=updated.epoch;
        planningSetupControls?.complete();renderAdoptionComplete(output,result.trackerProject);
        await route();return;
       }
       status.textContent=updated.state==='draining'?'Selection saved. Use Enable planning at the top to finish setup.':'Review cancelled.';
       displayReview();
       if(updated.state==='cancelled')await route();
      }catch(error){
       if(action==='review'){decision=undefined;displayReview();}
       status.textContent=error.message;
      }finally{transitionBusy=false;planningSetupControls?.busy(false);control.disabled=false;}
     }
     el('adoptionReview').onclick=()=>submitDecision('review');
     el('adoptionCancel').onclick=()=>submitDecision('cancel');
     displayReview();

    }catch(error){if(!button.isConnected)return;if(el('planningSetupStatus'))el('planningSetupStatus').textContent='';output.textContent=error.message;button.closest('.adoptionHeading').hidden=false;button.textContent='Retry loading work';}
    finally{button.disabled=false}
   });
   if(planningSetupControls)el('adoptionPreview').click();
  }
  const decisions=reconDecisions(p,advanced);
  if(p.auditReview&&session?.login&&window.mountAuditReview){
   const audit=document.createElement('section');audit.setAttribute('aria-label','Reconciliation');advanced.append(audit);
   if(decisions)advanced.append(decisions.history);
   window.mountAuditReview(audit,body=>api('features/'+p.id+'/audit-review',body),p.name||p.id,host=>renderBlockers(p,host),decisions);
  }
  else void decisions?.refresh();
  if(c.approved?.length||Object.keys(c.documentation?.exports||{}).length){
   advanced.insertAdjacentHTML('beforeend',section('Document Reconciliation',
    btn('reconPreview','Compare approved documents')+'<div id="reconFindings" aria-live="polite"></div>'));
   on('reconPreview',async()=>{
    const button=el('reconPreview'),output=el('reconFindings');
    button.disabled=true;
    output.textContent='Comparing approved document revisions…';
    try{
     const durable=p.planningLifecycle&&session?.login;
     let report=await api('features/'+p.id+(durable?'/recon':'/reconpreview'),
      durable?{key:crypto.randomUUID()}:{version:p.version});
     let executionUrl;
     if(report.operationId){
      report=await waitForN8nOperation(p.id,report,operation=>{
       output.innerHTML='<p>Reconciliation '+esc(operation.state)+'… '+(operation.executionUrl?link(operation.executionUrl,'Open in n8n'):'')+'</p>';
      },()=>output.isConnected);
      if(!output.isConnected)return;
      executionUrl=report.executionUrl;
      if(report.state!=='succeeded'){
       output.innerHTML='<p>Reconciliation failed. '+(executionUrl?link(executionUrl,'Open in n8n'):'')+'</p>';
       return;
      }
      report=report.result;
     }
     output.innerHTML=report.findings.map(finding=>'<article><h3>'+esc(finding.type.replaceAll('_',' '))+
      '</h3><p>'+esc(finding.reason)+'</p>'+[finding.a,finding.b].map(source=>
      '<blockquote>'+esc(source.verbatim)+'</blockquote><p class="muted">'+esc(source.sourceUrl||source.sourceId)+'</p>').join('')+
      (durable?'<form data-finding="'+esc(finding.id)+'"><p>'+esc(finding.temporalLabel||'')+'</p><div class="wpControlRow">'+
       '<label>Decision<select name="decision"><option value="ignore">Ignore</option><option value="fix">Request a fix</option>'+
       '<option value="doc_is_wrong">Request a documentation correction</option></select></label>'+
       '<label>Rationale<input name="rationale" required maxlength="2000"></label><button>Record decision</button></div></form>':'')+
      '</article>').join('')||'<p>No findings in the approved documents.</p>';
     for(const finding of report.diagramFindings??[]){
      const controls=p.diagramReviews?.find(review=>review.documentId===finding.documentId);
      const button=controls?'<button type="button" data-diagram-lock="'+esc(controls.id)+'" data-locked="'+String(finding.locked)+
       '" data-diagram-id="'+esc(finding.diagramId)+'">'+(finding.locked?'Unlock':'Lock')+'</button>':'';
      output.insertAdjacentHTML('afterbegin','<article><h3>'+esc(finding.type.replaceAll('_',' '))+'</h3><p>'+
       esc(finding.section)+' · '+esc(finding.reason)+'</p>'+button+'</article>');
     }
     output.querySelectorAll('[data-diagram-lock]').forEach(button=>button.onclick=()=>action('diagramdecision',
      {reviewId:button.dataset.diagramLock,diagramId:button.dataset.diagramId,decision:button.dataset.locked==='true'?'unlock':'lock'},
      'Saving diagram lock.'));
     if(executionUrl)output.insertAdjacentHTML('afterbegin','<p>'+link(executionUrl,'Open in n8n')+'</p>');
     decisions?.place();
     output.querySelectorAll('[data-finding]').forEach(form=>form.onsubmit=async event=>{
      event.preventDefault();
      const values=Object.fromEntries(new FormData(form));
      try{
       const result=await api('features/'+p.id+'/recon-decision',{...values,findingId:form.dataset.finding,key:crypto.randomUUID()});
       form.textContent='Decision recorded.';
       await decisions?.refresh();
      }catch(error){el('status').textContent=error.message;}
     });
    }catch(error){output.textContent=error.message}
    finally{button.disabled=false}
   });
  }
  window.planningSupportUI?.organize(advanced);
  const recordsSearch=el('search'),recordsType=el('type'),recordsResults=el('results');
  function filterRecords(){
   const query=recordsSearch.value.toLowerCase().trim(),type=recordsType.value;
   const rows=(snapshot?.items||[]).filter(w=>(type==='All types'||w.type===type)&&
    [w.id,w.title,w.status].join(' ').toLowerCase().includes(query));
   function subject(w){
    const children=snapshot.items.filter(item=>item.parent===w.id);
    if(!children.length&&!w.description)return esc(w.title);
    return '<details><summary>'+esc(w.title)+'</summary>'+markdown(w.description||'')+
     children.map(child=>'<div>'+subject(child)+'</div>').join('')+'</details>';
   }
   recordsResults.innerHTML=rows.length?'<table><thead><tr><th>ID</th><th>Subject</th><th>Type</th><th>Status</th><th>Revision</th></tr></thead><tbody>'+
    rows.map(w=>'<tr><td>'+providerLink('openproject','work_packages',w.id,'#'+w.id)+'</td><td>'+subject(w)+
     '</td><td>'+esc(w.type)+'</td><td><span class="badge">'+esc(w.status)+'</span></td><td>'+esc(w.revision)+'</td></tr>').join('')+
    '</tbody></table>':'<p class="empty">'+(snapshot?.items?.length?'No work packages match these filters.':'No linked work packages yet.')+'</p>';
  }
  if(session.admin){
   advanced.insertAdjacentHTML('beforeend',section('Link Existing Work Package',
    '<div class="wpControlRow"><label>OpenProject ID<input id="wpId" type="number" min="1"></label>'+btn('attach','Link to this feature')+'</div>'));
   on('attach',()=>work('Linking work package…',async()=>{
    await api('features/'+p.id+'/packages',{id:Number(el('wpId').value)});
    await route();
   }));
  }
  window.planningSupportUI?.organize(advanced);
  filterRecords();
  recordsSearch.oninput=recordsType.onchange=filterRecords;
  on('reload',async()=>{
   const button=el('reload'),notice=el('wpRecordsStatus');
   button.disabled=true;
   notice.textContent='Refreshing tracker records…';
   try{
    const updated=await api('features/'+p.id+'/snapshots');
    if(!notice.isConnected)return;
    snapshot=updated;
    filterRecords();
    notice.textContent='Tracker records refreshed.';
   }catch(error){notice.textContent=error.message;}
   finally{button.disabled=false;}
  });
  return;
 }
 if(screen==='Execution'){location.hash=dest(p,'Live Execution');return;}
 if(screen==='Settings'){renderProjectSettings(p,b);return}
 if(screen==='Live Execution'){
  if(window.renderLiveExecutionDesk)void window.renderLiveExecutionDesk(p,b,{markdown,userKey:session?.login||'local'});
  else b.textContent='Live Execution is unavailable. Reload to try again.';
  return;
 }
 if(screen==='Activity Log'){renderActivityLog(p,b);return}

}
window.renderLiveDeliveryControls=(p,b,{storyId=null}={})=>window.renderStoryDeliveryQueue(p,b,{api,storyId,approve:body=>action('gate1',body,'Approving story and starting implementation…'),cancel:id=>action('canceljob',{job_id:id},'Cancelling job…')});
function executionSettingsFields(prefix,saved={},inherited={},project=false){
 if(globalThis.executionProfileUI)return window.executionProfileUI.markup(prefix,saved,inherited,project);
 return '<p>'+(project?'Blank fields inherit System settings. Changes apply to the next generation request.':'Defaults apply to projects without overrides. Changes apply to new calls.')+'</p><div class="settingsFields">'+executionSettings.fields.map(([key,label,value,min,max,step])=>{
  const id=prefix+key,own=saved[key],effective=inherited[key]??value;
  if(typeof value==='boolean')return '<label>'+esc(label)+'<select data-execution-setting="'+key+'" id="'+id+'">'+(project?'<option value="">Inherit ('+(effective?'On':'Off')+')</option>':'')+'<option value="true"'+((own??(!project?effective:undefined))===true?' selected':'')+'>On</option><option value="false"'+((own??(!project?effective:undefined))===false?' selected':'')+'>Off</option></select></label>';
  return '<label>'+esc(label)+'<input data-execution-setting="'+key+'" id="'+id+'" type="number" min="'+min+'" max="'+max+'" step="'+(step||1)+'" value="'+esc(own??(project?'':effective))+'" placeholder="Inherit: '+effective+'"></label>';
 }).join('')+'</div><p class="muted">Artifact workers overlap independent artifacts and research. Model calls follow the System model concurrency limit. Disabling automated review is intended for workflow UAT; required structure, evidence checks and human approvals still apply.</p>';
}
function collectExecutionSettings(prefix){
 if(globalThis.executionProfileUI){const values=window.executionProfileUI.collect(prefix);if(values)return values;}
 const result={};
 for(const [key,,value] of executionSettings.fields){
  const input=el(prefix+key);if(!input||input.value==='')continue;
  result[key]=typeof value==='boolean'?input.value==='true':Number(input.value);
 }
 return result;
}
function applyFastUatSettings(prefix){
 const values={contextTokens:16384,writerContextTokens:16384,reviewContextTokens:16384,revisionContextTokens:16384,
  outputTokens:2048,writerOutputTokens:4096,reviewOutputTokens:2048,temperature:0.2,thinking:false,
  artifactWorkers:2,pmWorkers:1,maxRevisions:1,maxRepairs:1,reviewEnabled:true,conciseDrafts:true,researchEnabled:true,
  researchQueries:1,maxResearchCalls:4,researchCacheTtlDays:14};
 for(const [key,value] of Object.entries(values)){const input=el(prefix+key);if(input){input.value=String(value);if(input.dispatchEvent)input.dispatchEvent(new Event('input',{bubbles:true}));}}
}
function trackerLabel(destination){
 return destination?.name||(destination?'Name unavailable':'Unconfigured');
}

async function renderTrackerSettings(host,project,featureId=null,onSave=()=>{}){
 const path='projects/'+project.projectId+'/openproject'+(featureId?'/'+featureId:'');
 const states={configured:'✓ Connected',unconfigured:'Unconfigured',archived:'Project archived',missing:'Project missing',
  forbidden:'Insufficient permissions',unavailable:'Connection unavailable',owned:'Owned by another Auto-PM Project'};
 const state=value=>states[value]||states.unavailable;
 const button=(key,title,primary=false)=>'<button type="button" data-op="'+key+'"'+(primary?' class="primary"':'')+'>'+title+'</button>';
 const get=key=>host.querySelector('[data-op="'+key+'"]');
 const retry=()=>renderTrackerSettings(host,project,featureId,onSave);
 host.innerHTML='<p role="status">Checking OpenProject…</p>';
 let data;
 try{
  data=await api(path);
  if(data.revision==null)throw Error('OpenProject settings are unavailable.');
 }catch(error){
  host.innerHTML='<p role="alert">'+esc(error.message)+'</p>'+button('retry','Retry');
  get('retry').onclick=retry;return;
 }
 function paint(message=''){
  const radio=(mode,title)=>'<label class="opChoice"><input type="radio" name="opMode" value="'+mode+'" '+(data.mode===mode?'checked':'')+'>'+title+'</label>';
  const options=featureId?
   radio('inherit','Use Project Default · '+esc(trackerLabel(data.projectDefault)))+
   radio('override','Use a Different Project')+radio('create','Create a New Project'):
   '<div class="opActions">'+button('select','Select Project')+button('create','Create Project')+(data.effective?button('clear','Clear default'):'')+'</div>';
  host.innerHTML='<h3>'+(featureId?'OpenProject Destination':'OpenProject')+'</h3>'+
   (featureId?'':'<p>Features inherit this destination unless they have their own OpenProject project.</p>'+
    (data.inheriting==null?'':'<p>'+data.inheriting+' inheriting · '+data.overriding+' overriding</p>'))+
   '<div class="opCurrent"><span>'+(featureId?'Effective Destination':'Default OpenProject Project')+'</span>'+
   '<strong>'+esc(trackerLabel(data.effective))+'</strong>'+(data.effective?'<span>'+state(data.status)+'</span>':'')+'</div>'+
   (data.canEdit?'<fieldset aria-label="Choose OpenProject destination">'+options+
    '<div data-op="editor"></div><div data-op="preview" aria-live="polite"></div>'+
    '<div class="opActions">'+(data.mode==='override'?button('reset','Reset to default'):'')+
    button('save','Save destination',true)+button('cancel','Cancel')+'</div></fieldset>':
    '<p>Read-only'+(featureId?' · '+(data.mode==='override'?'Custom':'Inherited'):'')+'</p>')+
   '<p role="status">'+esc(message)+'</p>';
  if(!data.canEdit)return;
  const fields=host.querySelector('fieldset'),notice=host.querySelector('[role=status]');
  const editor=get('editor'),preview=get('preview'),save=get('save'),cancel=get('cancel');
  save.hidden=cancel.hidden=true;
  let pending;
  async function run(label,work){
   if(fields.disabled)return;
   fields.disabled=true;notice.textContent=label;
   try{await work();}
   catch(error){
    notice.textContent=error.message;
    if([403,409].includes(error.status)){
     save.hidden=true;
     notice.insertAdjacentHTML('beforeend',' '+button('retry','Reload settings'));
     get('retry').onclick=retry;
    }
   }finally{fields.disabled=false;}
  }
  function edit(){
   save.hidden=true;cancel.hidden=false;pending=null;
   preview.replaceChildren();editor.replaceChildren();notice.textContent='';
  }
  async function review(mode,destination){
   edit();
   const body={mode,destinationId:destination?.id??null,revision:data.revision,projectRevision:data.projectRevision};
   const label=trackerLabel(mode==='inherit'?data.projectDefault:destination);
   preview.innerHTML='<strong>'+'Selected'+' · '+esc(label)+'</strong>';
   notice.textContent='Checking permissions and dependencies…';
   const impact=await api(path,{action:'impact',...body});
   if(impact.changeBlockers.length){
    notice.textContent=impact.changeBlockers.join(' ');return;
   }
   notice.textContent=(featureId?'Only this Feature will change.':impact.inheriting+' inheriting Features will use this default. Overrides stay unchanged.')+
    ' Save to apply. Existing work packages will stay in place.';
   pending=body;save.hidden=false;
  }
  function selectProject(){
   edit();
   editor.innerHTML='<label>Project name or identifier<input type="search" maxlength="160"></label>'+
    '<div class="opActions">'+button('search','Search')+'</div><div data-op="results"></div>';
   const input=editor.querySelector('input'),results=get('results');
   function search(page=1,query=input.value.trim()){
    return run('Searching OpenProject…',async()=>{
     results.replaceChildren();
     const {items,more}=await api(path,{action:'search',query,page});
     notice.textContent=items.length?'Page '+page:'No matching projects. Try another name or identifier.';
     for(const item of items){
      const row=document.createElement('button');
      row.type='button';row.disabled=item.status!=='configured';
      row.textContent=item.name+' · '+item.identifier+(row.disabled?' · '+state(item.status):'');
      row.onclick=()=>run('Checking destination…',()=>review(featureId?'override':'default',item));
      results.append(row);
     }
     results.insertAdjacentHTML('beforeend','<div class="opActions">'+(page>1?button('previous','Previous'):'')+(more?button('next','Next'):'')+'</div>');
     if(page>1)get('previous').onclick=()=>search(page-1,query);
     if(more)get('next').onclick=()=>search(page+1,query);
    });
   }
   input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();void search();}};
   get('search').onclick=()=>search();
   void search().then(()=>input.focus());
  }
  function createProject(){
   edit();
   editor.innerHTML='<label>New OpenProject project name<input maxlength="160" value="'+esc(project.name)+'"></label>'+
    '<p>Creates and connects the new OpenProject project immediately. '+(featureId?'Only this Feature will change.':data.inheriting+' inheriting Features will use this default. Overrides stay unchanged.')+' Existing work packages will stay in place.</p>'+
    button('confirm','Create and connect');
   const input=editor.querySelector('input');input.focus();
   get('confirm').onclick=()=>run('Creating OpenProject project…',async()=>{
    const name=input.value.trim();
    if(!name)throw Error('Enter a project name.');
    data=await api(path,{action:'createAndBind',name,revision:data.revision,projectRevision:data.projectRevision});
    onSave(data);paint('Destination saved.');
   });
  }
  if(featureId){
   for(const input of fields.querySelectorAll('input[type=radio]')){
    input.onclick=()=>{
     if(input.value==='inherit')return run('Checking default…',()=>review('inherit',null));
     if(input.value==='create')return createProject();
     selectProject();
    };
   }
   if(data.mode==='override'&&host.closest('.projectSettingsPage')){
     editor.innerHTML=button('change','Change project');
     get('change').onclick=selectProject;
    }
    if(get('reset'))get('reset').onclick=()=>fields.querySelector('[value=inherit]').click();

  }else{
   get('select').onclick=selectProject;get('create').onclick=createProject;
   if(get('clear'))get('clear').onclick=()=>run('Checking impact…',()=>review('default',null));
  }
  cancel.onclick=()=>paint();
  save.onclick=()=>run('Saving destination…',async()=>{
   if(!pending)return;
   const result=await api(path,{action:'save',...pending});
   if(result.changeBlockers?.length&&result.revision===data.revision){notice.textContent=result.changeBlockers.join(' ');return;}
   data=result;onSave(data);paint('Destination saved.');
  });
 }
 paint();
}

function renderProjectSettings(p,body,{intake=!p||isIntake(p),saveIntake}={}){
 const s=p?.content.settings||{};
 const groups=intake?[]:[
  ['Discovery',['intake','research','webResearch']],
  ['Documentation',['writer','reviewer','criteria']],
  ['Architecture and Foundation',['architecture']],
  ['Planning and support',['backlog','groom','regroom','assistant']],
  ['Implementation and QA',['develop','remediate','qa_stage_one']],
 ];
 const picker=key=>'<div class="agentPicker"><div class="agentIdentity">'+esc(p?.agentRoles?.[key]||'Intake product manager')+'</div><label class="agentProvider">Provider / API key<select id="model-key-'+key+'"><option value="">Local Models</option></select></label><div class="agentModelField"><label for="local-model-'+key+'" id="local-model-label-'+key+'">Local model</label><select id="local-model-'+key+'" aria-describedby="local-model-help-'+key+'"><option value="">Use inherited model</option></select><label for="model-'+key+'" id="hosted-model-label-'+key+'" hidden>Model name</label><input id="model-'+key+'" type="text" maxlength="512" autocomplete="off" hidden placeholder="Enter the provider’s exact model name"><small id="local-model-help-'+key+'">'+(key==='regroom'?'Blank inherits the story grooming model.':(intake?'Blank uses the project or System default.':'Blank follows the feature model or Auto-PM default.'))+'</small></div>'+(p?.id?'<div class="agentActions"><button id="model-test-'+key+'" type="button" aria-label="Test '+esc(p?.agentRoles?.[key]||key)+' model">Test model</button><button id="prompt-edit-'+key+'" type="button" class="promptEditButton">'+(!p.projectPromptEditingEnabled&&p.agentPromptDetails?.[key]?'View prompt':'Edit prompts')+'</button></div><span class="agentTestResult" id="model-test-result-'+key+'" role="status"></span><p class="agentPromptNotice" data-prompt-model-notice="'+key+'" hidden></p>':'')+'</div>';
 const field=(label,id,value,attributes='')=>'<label>'+label+'<input id="'+id+'" value="'+esc(value)+'" '+attributes+'></label>';
 const saveButton=btn('saveSettings',intake?'Save model':'Save settings',true);
 const bulkPanel=intake?'':'<dialog id="projectModelsPanel" class="wpDrawer projectModelsDrawer" aria-labelledby="projectModelsPanelTitle" aria-describedby="projectModelsPanelHelp"><header class="projectModelsPanelHeader"><div><h2 id="projectModelsPanelTitle">Update all models</h2><p>'+esc(p.name||'This project')+'</p></div><button type="button" id="closeAllModels" aria-label="Close model settings panel">×</button></header><div class="projectModelsPanelBody"><p id="projectModelsPanelHelp">Choose one provider and model for all '+groups.flatMap(([,keys])=>keys).length+' roles and the default chat model in this feature.</p><label>Provider / API key<select id="bulkModelKey"><option value="">Local Models</option></select></label><label id="bulkLocalModelLabel">Local model<select id="bulkLocalModel"><option value="">Choose an installed model</option></select></label><label id="bulkHostedModelLabel" hidden>Model name<input id="bulkHostedModel" maxlength="512" autocomplete="off" placeholder="Enter the provider’s exact model name"></label><p id="bulkModelStatus" role="status" aria-live="polite"></p></div><footer class="projectModelsPanelFooter"><button type="button" id="cancelAllModels">Cancel</button><button type="button" class="primary" id="applyAllModels">Update all models</button></footer></dialog>';
 const catalog='<div class="catalogStatus" role="status" aria-live="polite"></div><button id="refreshModels" type="button">Refresh local models</button>';
 let html;
 if(intake){
  html='<div class="projectSettings">'+catalog+picker('intake')+'<div class="modelHeader intakeSettingsActions">'+saveButton+(saveIntake?'':'<a href="#intake/'+p.id+'">Return to intake</a>')+'</div></div>';
 }else{
  const categories=[['general','General'],['models','AI &amp; Models'],['execution','Execution'],['integrations','Integrations']];
  const tab=(id,content)=>'<section id="project-settings-'+id+'" hidden>'+content+'</section>';
  const general='<h2>Prompt context</h2><p>These preferences apply only to this feature.</p>'+
   '<label class="featureCheck"><input type="checkbox" id="summarizeContext" '+(s.summarizeContext!==false?'checked':'')+' aria-describedby="summarizeContextHelp">Summarize prompt context</label>'+
   '<p id="summarizeContextHelp">Clear to include full sources where supported. Larger prompts may exceed the model’s context limit.</p>'+
   '<h2>Assistant and story limits</h2><div class="settingsFields">'+field('Passages per assistant answer','topK',s.topK??8,'type="number" min="1" max="32"')+field('Maximum characters per story','budget',s.storyBudget??16000,'type="number" min="1500" max="64000"')+'</div>';
  const ai='<h2>Default chat model</h2><p>Leave the model blank with Local Models selected to use the Auto-PM default'+(p.chatModel?' ('+esc(p.chatModel)+')':'')+'. Manage feature API keys in Integrations.</p>'+
   '<div class="settingsFields"><label>Default chat provider / API key<select id="projectDefaultChatKey"><option value="">Local Models</option></select></label>'+
   '<label>Feature model<input id="projectDefaultChatModel" value="'+esc(s.modelDefaults?.chat||'')+'" placeholder="Use Auto-PM default"></label></div>'+
   '<div class="agentModelsHeader"><div><h2>Agent models</h2><p>Blank roles follow the feature chat model. Re-grooming follows grooming first.</p></div></div>'+catalog+
   '<div class="agentGroups">'+groups.map(([title,keys])=>'<section class="agentGroup"><h3>'+title+'</h3>'+keys.map(picker).join('')+'</section>').join('')+'</div>';
  const execution='<h2>Execution repository</h2><p>These values belong to this feature. Use an authorized repository and its approved commit. A blank branch uses main.</p><div class="settingsFields">'+field('Repository ID','repoId',s.repositoryId)+field('Base branch','baseBranch',s.baseBranch||'main')+field('Approved base SHA','baseSha',s.baseSha)+'</div>'+
   executionSettingsFields('projectExec-',s.executionSettings,p.executionSettingsDefaults,true)+
   '<button type="button" id="fastUatProject">Fill fast UAT defaults</button><p role="status" id="uatNotice">Stages shorter runs and sets the feature chat model to local qwen3:4b. Review before saving.</p>';
  const integrations=
  '<section><h2>Outline</h2><div class="outlineSettings">'+
  '<div class="outlineSettingRow"><button class="outlineYesNo" id="diagramChecks" type="button" role="switch" aria-label="Check for workflow diagrams on publish" aria-describedby="diagramChecksHelp" aria-checked="'+(s.diagramChecks!==false)+'" value="'+(s.diagramChecks!==false)+'">'+(s.diagramChecks===false?'No':'Yes')+'</button>'+
  '<div class="outlineSettingText"><h3>Workflow diagrams</h3><p id="diagramChecksHelp">Check published documentation for workflow diagrams. Use Save settings to apply this preference.</p></div></div>'+
  '<div class="outlineSettingRow">'+(p.content.outlineCollection?.id?btn('fullWidthOutline','Sync Outline'):'<span aria-hidden="true"></span>')+'<div class="outlineSettingText"><h3>Page width</h3><p>'+(p.content.outlineCollection?.id?
   'Make existing pages in this feature’s Outline collection full width.':'Connect an Outline collection to update its pages.')+'</p></div>'+
   '</div><p class="outlineSettingsStatus" id="fullWidthOutlineStatus" role="status" aria-live="polite" hidden></p></div></section>'+
   (p.projectId?'<section class="opSettings"></section>':'')+
   '<div id="project-settings-credentials"></div><section><h2>API keys</h2><div id="project-settings-apikeys"></div></section><div id="featureManager"></div>';
  html='<div class="projectSettings projectSettingsPage"><div class="modelHeader projectSettingsHeader"><div><h2>Feature settings</h2>'+
   '<div class="featureMeta">Feature ID <code>'+esc(p.id)+'</code><button type="button" id="copyFeatureId">Copy ID</button><span role="status" id="copyIdStatus"></span></div></div>'+
   '<div class="projectSettingsActions"><button type="button" id="openAllModels" aria-haspopup="dialog" aria-controls="projectModelsPanel" hidden>Update all models</button>'+saveButton+'</div></div><p id="featureSettingsError" role="alert" hidden></p>'+
   '<nav class="subtabs" aria-label="Feature settings categories">'+categories.map(([id,label])=>'<button type="button" id="project-settings-button-'+id+'" data-project-settings="'+id+'" aria-controls="project-settings-'+id+'">'+label+'</button>').join('')+'</nav>'+
   tab('general',general)+tab('models',ai)+tab('execution',execution)+tab('integrations',integrations)+bulkPanel+'</div>';
 }
 if(intake&&p?.id)html=html.slice(0,-6)+'<section><button id="projectIntakeKeysToggle" type="button">API keys</button><div id="projectIntakeKeys" hidden></div></section></div>';
 body.innerHTML=html;
 globalThis.executionProfileUI?.bind('projectExec-',s.executionSettings,p?.executionSettingsDefaults,true);
 const panel=body.querySelector('.projectSettings');
 if(p?.projectId&&!saveIntake){
  if(intake)panel.insertAdjacentHTML('beforeend','<section><div class="opSettings"></div></section>');
  const mount=panel.querySelector('.opSettings');
  if(intake)void renderTrackerSettings(mount,p,p.id);
 }
 let intakeKeysLoaded=false;
 on('projectIntakeKeysToggle',()=>{
  const target=el('projectIntakeKeys');target.hidden=!target.hidden;
  if(!intakeKeysLoaded){intakeKeysLoaded=true;renderProjectApiKeys(p,target);}
 });
 if(!intake){
  globalThis.AutoPMDesign?.settingsPicker(panel.querySelector('.subtabs'));
  const buttons=panel.querySelectorAll('[data-project-settings]');
  const saved=renderProjectSettings.active;
  const selectCategory=id=>{
   renderProjectSettings.active={projectId:p.id,id};
   for(const button of buttons){
    const selected=button.dataset.projectSettings===id;
    button.classList.toggle('active',selected);
    button.setAttribute('aria-pressed',String(selected));
    el(button.getAttribute('aria-controls')).hidden=!selected;
   }
   el('openAllModels').hidden=id!=='models';
   if(id==='models')Promise.resolve().then(()=>loadProjectKeys());
   if(id==='integrations'){
    const tracker=panel.querySelector('.opSettings');
    if(p.projectId&&!tracker.hasChildNodes())void renderTrackerSettings(tracker,p,p.id);
    void loadCredentials();
    if(!keysLoaded){keysLoaded=true;renderProjectApiKeys(p,el('project-settings-apikeys'));}
    mountScopedManager(el('featureManager'),{featureId:p.id,projectId:p.projectId,name:p.name||p.title||p.id},p.archived);
   }
  };
  let credentialsLoaded=false,keysLoaded=false;
  async function loadCredentials(){
   if(credentialsLoaded)return;
   credentialsLoaded=true;
   const target=el('project-settings-credentials');
   target.innerHTML='<p role="status">Loading credentials…</p>';
   try{
    const credentials=await api('features/'+p.id+'/credentials');
    if(!panel.isConnected)return;
    renderCredentials(p,target,credentials);
   }catch(error){
    if(!panel.isConnected)return;
    credentialsLoaded=false;
    target.innerHTML='<p role="status">'+esc(error.message)+'</p><button type="button" id="retryCredentials">Retry</button>';
    on('retryCredentials',()=>void loadCredentials());
   }
  }
  for(const button of buttons)button.onclick=()=>selectCategory(button.dataset.projectSettings);
  on('copyFeatureId',async()=>{
   const status=el('copyIdStatus');
   try{await navigator.clipboard.writeText(p.id);status.textContent='Copied';}
   catch{status.textContent='Select the ID to copy it manually.';}
  });
  selectCategory(saved?.projectId===p.id?saved.id:'general');
 }

 on('fastUatProject',()=>{
  const inherit=el('projectExec-profile-inherit');
  if(inherit?.checked)inherit.click();
  applyFastUatSettings('projectExec-');
  el('uatNotice').textContent='Unsaved UAT settings. Check that qwen3:4b is installed in AI & Models before saving.';
  el('projectDefaultChatModel').value='qwen3:4b';defaultChatKeyId=null;el('projectDefaultChatKey').value='';roles.forEach(renderModelOptions);});
 const roles=intake?['intake']:groups.flatMap(([,keys])=>keys);
 const selection=Object.fromEntries(roles.map(role=>{
  const value=s.agentModels?.[role];return [role,typeof value==='string'?{model:value,key_id:null}:{model:value?.model||'',key_id:value?.key_id||null}];
 }));
 let modelLabels={},modelAliases={},projectKeys=[],localModels=[],modelsLoading=false,modelsLoaded=false,defaultChatKeyId=s.modelDefaults?.chatKeyId||null;
 function renderBulkModels(){
  if(intake)return;
  const hosted=!!el('bulkModelKey').value,local=el('bulkLocalModel'),selected=local.value;
  el('bulkLocalModelLabel').hidden=hosted;el('bulkHostedModelLabel').hidden=!hosted;
  local.innerHTML='<option value="">Choose an installed model</option>'+localModels.map(model=>'<option value="'+esc(model)+'">'+esc(modelLabels[model]||model)+'</option>').join('');
  local.value=selected;local.disabled=modelsLoading;
 }
 if(!intake){
  el('bulkModelKey').onchange=renderBulkModels;
  el('projectDefaultChatKey').onchange=event=>{defaultChatKeyId=event.target.value||null;el('projectDefaultChatModel').placeholder=defaultChatKeyId?'Enter the provider’s exact model name':'Use System chat model';};
 }
 let updatingAllModels=false;
 on('openAllModels',()=>{el('bulkModelStatus').textContent='';el('projectModelsPanel').showModal();void loadProjectKeys();});
 const closeModelPanel=()=>{if(!updatingAllModels)el('projectModelsPanel').close();};
 on('closeAllModels',closeModelPanel);on('cancelAllModels',closeModelPanel);
 if(!intake)el('projectModelsPanel').oncancel=event=>{if(updatingAllModels)event.preventDefault();};
 on('applyAllModels',async()=>{
  if(updatingAllModels)return;
  const key_id=el('bulkModelKey').value||null,model=(key_id?el('bulkHostedModel'):el('bulkLocalModel')).value;
  const status=el('bulkModelStatus');
  if(!model.trim()){status.textContent='Choose or enter a model before applying it to all roles.';return;}
  if(key_id&&!projectKeys.some(key=>key.id===key_id&&key.configured!==false)){status.textContent='Choose a configured API key belonging to this feature.';return;}
  for(const role of roles){
   selection[role]={model,key_id};el('model-'+role).value=model;el('model-key-'+role).value=key_id||'';renderModelOptions(role);
   const result=el('model-test-result-'+role);if(result)result.textContent='';
   if(typeof window!=='undefined')window.projectPrompts?.modelChanged(panel,role);
  }
  defaultChatKeyId=key_id;el('projectDefaultChatKey').value=key_id||'';el('projectDefaultChatModel').value=model;
  const submit=el('applyAllModels');updatingAllModels=true;submit.disabled=true;status.textContent='Updating all models…';
  try{
   await saveProjectSettings({modelsOnly:true});
   if(panel.isConnected)status.textContent=el('status')?.textContent||'All models updated.';
  }catch(error){status.textContent=error.message;}
  finally{updatingAllModels=false;submit.disabled=false;}
 });
 function renderModelOptions(key){
  const value=selection[key],local=!value.key_id,select=el('local-model-'+key);
  select.hidden=el('local-model-label-'+key).hidden=!local;
  el('model-'+key).hidden=el('hosted-model-label-'+key).hidden=local;
  el('local-model-help-'+key).hidden=!local;
  const chat=intake?s.modelDefaults?.chat:el('projectDefaultChatModel').value;
  const inherited=key==='regroom'?'Inherit story grooming model':(intake?'Use project default':chat?'Feature default':'Auto-PM default')+((chat||p?.chatModel)?' ('+(chat||p.chatModel)+')':'');
  const choices=Object.hasOwn(modelAliases,value.model)?localModels.map(name=>name===modelAliases[value.model]?value.model:name):localModels;
  select.innerHTML='<option value="">'+esc(inherited)+'</option>'+choices.map(model=>'<option value="'+esc(model)+'">'+esc(modelLabels[model]||model)+'</option>').join('')+(value.model&&!choices.includes(value.model)?'<option value="'+esc(value.model)+'">'+esc(value.model)+(modelsLoaded?' (not installed)':' (saved)')+'</option>':'');
  select.value=value.model;
  select.disabled=modelsLoading;
 }
 function showRecommendations(items){
  panel.querySelector('[data-recommendations]')?.remove();
  if(!items?.length)return;
  const anchor=panel.querySelector(intake?'#refreshModels':'#project-settings-models .agentGroups');
  const box=document.createElement(intake?'section':'details');
  box.dataset.recommendations='true';
  box.className='settingsGroup';
  anchor.after(box);
  const add=(parent,tag,text,action)=>{
   const node=document.createElement(tag);
   node.textContent=text;
   if(action){node.type='button';node.onclick=action;}
   parent.append(node);
   return node;
  };
  add(box,intake?'h3':'summary','Local model recommendations');
  const message=add(box,'p','Review draft changes before saving. Hardware fit does not establish coding quality.');
  function assign(role,item){
   if(!item.usable||!panel.isConnected)return;
   selection[role]={model:item.model,key_id:null};
   el('model-'+role).value=item.model;
   el('model-key-'+role).value='';
   renderModelOptions(role);
   window.projectPrompts?.modelChanged(panel,role);
   message.textContent='Updated the draft. Save settings to use these models.';
  }
  add(box,'button','Apply recommended assignments',()=>{
   for(const role of roles){
    const item=items.find(i=>i.recommended!==false&&i.agents.includes(role)&&i.usable);
    if(item&&!selection[role].model&&!selection[role].key_id)assign(role,item);
   }
  });
  for(const item of items){
   const targets=roles.filter(role=>item.agents.includes(role));
   if(!targets.length)continue;
   add(box,'h4',(item.recommended?'Recommended. ':'Alternative. ')+item.model+' \u00b7 '+(item.installed?'Installed':'Not installed'));
   add(box,'p',item.reason);
   for(const role of targets){
    const row=add(box,'div',(p?.agentRoles?.[role]||role)+' \u00b7 ');
    if(item.usable)add(row,'button','Use installed model',()=>assign(role,item));
    else if(!item.installed&&typeof session!=='undefined'&&session.admin){
     add(row,'button','Download and use',async event=>{
      if(!confirm('Download about '+(item.downloadBytes/1e9)+' GB and update this draft assignment?'))return;
      const control=event.currentTarget;
      control.disabled=true;
      const original=JSON.stringify(selection[role]);
      try{
       let {download}=await api('settings',{action:'downloadLocalModel',model:item.model});
       while(download?.model===item.model&&download.state==='running'&&control.isConnected){
        message.textContent=download.message;
        await new Promise(done=>setTimeout(done,2000));
        ({download}=await api('settings?modelDownload=1'));
       }
       if(!control.isConnected)return;
       if(download?.model!==item.model||download.state!=='complete')throw Error('Refresh inventory and check the download.');
       const updated=await loadLocalModels();
       const ready=updated?.find(i=>i.model===item.model&&i.usable);
       if(ready&&original===JSON.stringify(selection[role]))assign(role,ready);
      }catch(error){message.textContent=error.message;}
      finally{control.disabled=false;}
     });
    }else add(row,'small','Check installation and runtime in Models and services. ');
    add(row,'button','Choose another model',()=>el((selection[role].key_id?'model-':'local-model-')+role).focus());
   }
  }
  for(const model of localModels){
   const users=roles.filter(role=>!selection[role].key_id&&(modelAliases[selection[role].model]||selection[role].model)===model);
   add(box,'p',model+' \u00b7 '+(users.map(role=>p?.agentRoles?.[role]||role).join(', ')||'No explicit assignment in this view'));
  }
 }
 async function loadLocalModels(){
  if(modelsLoading)return;
  modelsLoading=true;
  const refresh=el('refreshModels'),status=panel.querySelector('.catalogStatus');
  refresh.disabled=true;status.textContent='Loading local models…';
  roles.forEach(renderModelOptions);
  try{
   const result=await api('models?provider=ollama');
   if(!panel.isConnected)return;
   modelLabels=result.labels||{};modelAliases=result.aliases||{};
   localModels=[...new Set((result.models||[]).filter(model=>typeof model==='string'))];modelsLoaded=true;
   status.textContent=result.notice||(localModels.length?'':'No installed Ollama models found. Install a model in Ollama, then refresh.');
   showRecommendations(result.recommendations);
   return result.recommendations;
  }catch(error){if(panel.isConnected)status.textContent='Could not load Ollama models. '+error.message+' Refresh to try again.';}
  finally{modelsLoading=false;if(panel.isConnected){refresh.disabled=false;roles.forEach(renderModelOptions);renderBulkModels();}}
 }
 on('refreshModels',()=>void loadLocalModels());
 function renderKeyOptions(){
  if(!panel.isConnected)return;
  for(const key of roles){
   const value=selection[key],missing=value.key_id&&!projectKeys.some(item=>item.id===value.key_id);
   const control=el('model-key-'+key);
   control.innerHTML='<option value="">Local Models</option>'+(missing?'<option value="'+esc(value.key_id)+'">Key missing — agent cannot run</option>':'')+projectKeys.map(item=>'<option value="'+esc(item.id)+'">'+esc(item.label)+(item.scope==='platform'?' (platform)':'')+'</option>').join('');
   control.value=value.key_id||'';
   renderModelOptions(key);
   const notice=el('model-test-result-'+key);if(notice&&missing)notice.textContent='Key missing — agent cannot run.';
  }
  if(!intake){
   const control=el('projectDefaultChatKey'),missing=defaultChatKeyId&&!projectKeys.some(key=>key.id===defaultChatKeyId);
   const options=projectKeys.map(key=>'<option value="'+esc(key.id)+'">'+esc(key.label)+(key.scope==='platform'?' (platform)':'')+'</option>').join('');
   control.innerHTML='<option value="">Local Models</option>'+(missing?'<option value="'+esc(defaultChatKeyId)+'">Key missing — chat cannot run</option>':'')+options;control.value=defaultChatKeyId||'';
   const bulk=el('bulkModelKey'),selected=bulk.value;
   bulk.innerHTML='<option value="">Local Models</option>'+options;bulk.value=selected;renderBulkModels();
  }
 }
 async function loadProjectKeys(){
  if(!p?.id&&!(typeof session!=='undefined'&&session.admin)){renderKeyOptions();return;}
  try{const result=await api(p?.id?'features/'+p.id+'/apikeys':'settings/apikeys');projectKeys=result.keys||[];renderKeyOptions();}
  catch(error){if(panel.isConnected)panel.querySelector('.catalogStatus').textContent=error.message;}
 }
 for(const key of roles){
  on('prompt-edit-'+key,()=>!p.projectPromptEditingEnabled&&p.agentPromptDetails?.[key]?window.projectPrompts?.openDetails(p,key):window.projectPrompts?.open(p,key));
  const input=el('model-'+key);input.value=selection[key].model;
  input.oninput=input.onchange=event=>{selection[key].model=event.target.value;if(typeof window!=='undefined')window.projectPrompts?.modelChanged(panel,key);};
  el('local-model-'+key).onchange=event=>{input.value=event.target.value;input.onchange(event);};
  renderModelOptions(key);
  el('model-key-'+key).onfocus=()=>void loadProjectKeys();
  el('model-key-'+key).onchange=event=>{selection[key].key_id=event.target.value||null;renderModelOptions(key);if(typeof window!=='undefined')window.projectPrompts?.modelChanged(panel,key);};
  on('model-test-'+key,async()=>{
   const button=el('model-test-'+key),result=el('model-test-result-'+key);button.disabled=true;result.textContent='Testing…';
   try{
    const inherited=key==='regroom'?selection.groom:null;
    const chat=intake?s.modelDefaults?.chat:el('projectDefaultChatModel').value;
    const fallback=chat||defaultChatKeyId?{model:chat||'',key_id:defaultChatKeyId}:{model:p.chatModel,key_id:p.chatKeyId??null};
    const value=selection[key].model||selection[key].key_id?{...selection[key]}:inherited?.model||inherited?.key_id?{...inherited}:fallback;
    const response=await api('features/'+p.id+'/modeltest',{agent:key,assignment:value});
    result.textContent=(response.model||'Provider did not return a model name')+' · '+response.latency_ms+' ms';
   }catch(error){result.textContent=error.message;}finally{button.disabled=false;}
  });
 }
 if(!intake)el('projectDefaultChatModel').oninput=()=>roles.forEach(renderModelOptions);
 void loadProjectKeys();
 void loadLocalModels();
 on('diagramChecks',()=>{
  const toggle=el('diagramChecks'),enabled=toggle.value!=='true';
  toggle.value=String(enabled);toggle.setAttribute('aria-checked',String(enabled));toggle.textContent=enabled?'Yes':'No';
 });
 on('fullWidthOutline',async()=>{
  const button=el('fullWidthOutline');
  const status=el('fullWidthOutlineStatus');
  button.disabled=true;
  status.hidden=false;
  status.textContent='Updating Outline pages…';
  try{
   const {updated,alreadyFullWidth,failed}=await api('features/'+p.id+'/fullwidthoutline',{version:p.version});
   const total=updated+alreadyFullWidth;
   status.textContent=total||failed?
    (failed?total+' pages are full width. '+failed+' could not be updated. Try again to retry.':total+' '+(total===1?'page is':'pages are')+' now full width.'):
    'The project collection contains no pages.';
  }catch(error){
   status.textContent=error.message;
  }finally{
   button.disabled=false;
  }
 });
 function saveProjectSettings({modelsOnly=false}={}){
  if(intake){
   const chosen=selection.intake,input=el('model-intake');
   if(chosen?.key_id&&!chosen.model.trim()){
    const notice=panel.querySelector('.catalogStatus');notice.textContent='Enter the provider’s model name before saving.';
    input.focus();return;
   }
   const intakeModel=chosen?.model?{...chosen}:'';
   if(saveIntake)return saveIntake(intakeModel);
   return action('intakesettings',{intakeModel},'Saving settings…');
  }
  const agentModels={};
  for(const key of roles){
   const value=selection[key];
   agentModels[key]=value;
  }
  if(modelsOnly)return action('modelsettings',{agentModels,defaultChatModel:el('projectDefaultChatModel').value,defaultChatKeyId},'Updating all models…');
  const error=el('featureSettingsError');
  error.hidden=true;
  const invalid=(tab,message,input)=>{
   el('project-settings-button-'+tab).onclick();
   error.hidden=false;error.textContent=message;
   input?.focus?.();
  };
  if(defaultChatKeyId&&!el('projectDefaultChatModel').value.trim())
   return invalid('models','Enter a chat model for the selected API key.',el('projectDefaultChatModel'));
  for(const key of roles){
   if(selection[key].key_id&&!selection[key].model.trim())
    return invalid('models','Enter a model for '+(p.agentRoles?.[key]||key)+'.',el('model-'+key));
  }
  for(const id of ['topK','budget']){
   const input=el(id);
   if(input.validity&&(!input.value||!input.validity.valid))
    return invalid('general','Enter a whole number between '+input.min+' and '+input.max+'.',input);
  }
  let executionSettings;
  try{executionSettings=collectExecutionSettings('projectExec-');}
  catch(cause){return invalid('execution',cause.message);}
  return action('settings',{agentModels,defaultChatModel:el('projectDefaultChatModel').value,defaultChatKeyId,executionSettings,summarizeContext:el('summarizeContext').checked,diagramChecks:el('diagramChecks').value==='true',topK:Number(el('topK').value),storyBudget:Number(el('budget').value),repositoryId:el('repoId').value,baseBranch:el('baseBranch').value,baseSha:el('baseSha').value},'Saving settings…');
 }
 on('saveSettings',saveProjectSettings);
}

function renderCredentials(p,b,profile){
 if(p.projectId){
  b.innerHTML=section('Inherited Project connections','<p>Only the parent project can change these workflow connections.</p><p><a href="#projects/'+esc(p.projectId)+'/connections">Open Project connections</a></p><div class="featureMeta">'+['workspace','feedback','snapshots'].map(s=>'<span>'+s[0].toUpperCase()+s.slice(1)+' · '+esc(profile[s+'_path']||'Not configured')+'</span>').join('')+'</div>');
  return;
 }
 b.innerHTML=section('Project connection credentials','<p>'+esc(p.name)+' uses '+(profile.custom?'a project-specific workflow key.':'the installation’s default connection bindings.')+'</p><p>Outline and OpenProject API secrets are bound to their integration workflows in '+link('https://service.invalid/home/credentials','n8n Credentials')+'.</p>'+
 ['workspace','feedback','snapshots'].map(s=>'<label>'+s[0].toUpperCase()+s.slice(1)+' workflow path<input id="'+s+'" value="'+esc(profile[s+'_path'])+'"></label>').join('')+
 (session.admin?'<label>Project workflow key<input id="key" type="password" autocomplete="new-password" placeholder="Enter a key to set or rotate it"></label><div class="row">'+btn('bind','Save project binding',true)+(profile.custom?btn('inherit','Use installation defaults'):'')+'</div>':'<small>Administrator access is required to change credentials.</small>'));
 const update=body=>work('Updating credentials…',async()=>{profile=await api('features/'+p.id+'/credentials',body);if(b.isConnected)renderCredentials(p,b,profile)});
 on('bind',()=>update({workspace_path:el('workspace').value,feedback_path:el('feedback').value,snapshots_path:el('snapshots').value,key:el('key').value}));on('inherit',()=>update({inherit:true}));
}
function renderProjectApiKeys(p,target){
 let editingId=null,uploaded=null,uploadGeneration=0;
 const endpoint=p?'features/'+p.id+'/apikeys':'settings/apikeys';
 target.innerHTML='<section class="prefCard"><div class="prefToolbar"><h3>Saved credentials</h3><button type="button" class="primary" id="addCredential">Add key</button></div><p>'+(p?'Feature credentials stay here. Shared platform keys can only be edited in Application settings.':'Choose a shared key in <a href="#settings/services">Models and services</a>. Feature keys remain separate.')+' Saved secrets cannot be viewed.</p><div id="projectKeyList" class="prefTable" role="status">Loading keys...</div><p role="status" id="keyFeedback"></p></section>'+
  '<dialog class="wpDrawer" aria-labelledby="projectKeyFormTitle" id="keyDrawer"><button type="button" data-dismiss class="drawerClose" aria-label="Close key editor">Close</button><h3 id="projectKeyFormTitle">Add key</h3><p>'+(p?'Feature credential':'Shared platform credential')+'</p><p>Use the provider HTTPS base URL without credentials, query parameters or fragments. Paste one key or import a file and select one entry. Changing the endpoint changes the configuration revision and requires fresh approval.</p><label>Label<input id="projectKeyLabel" maxlength="100" autocomplete="off"></label>'+
  '<label>Endpoint base URL<input id="projectKeyEndpoint" type="url" placeholder="https://api.example.com/v1" autocomplete="off"></label>'+
  '<label>API key<input id="projectKeySecret" type="password" autocomplete="new-password"></label><small>Manage usage and spending in your provider dashboard.</small>'+
  '<label>Or upload a text, .env or JSON file (16 KiB maximum)<input id="projectKeyFile" type="file" accept=".txt,.text,.env,.json,text/plain,application/json"></label>'+
  '<label id="projectKeyChoiceLabel" hidden>Which entry should be used?<select id="projectKeyChoice"><option value="">Choose an entry</option></select></label>'+
  '<footer class="settingsSaveBar"><button class="primary" id="projectKeySave" type="button">Save key</button><button id="projectKeyCancel" data-dismiss type="button">Cancel</button></footer><p id="projectKeyStatus" role="status"></p></dialog>';
 const get=id=>target.querySelector('#'+id),status=get('projectKeyStatus');
 const addCredential=get('addCredential');
 if(target.matches('[data-project-keys]')){
  addCredential.textContent='Add Key';
  target.closest('.projectIntegrations').querySelector('.projectIntegrationHeader').append(addCredential);
 }
 const reset=()=>{
  ++uploadGeneration;editingId=null;uploaded=null;get('projectKeyLabel').value='';get('projectKeyEndpoint').value='';get('projectKeySecret').value='';get('projectKeyFile').value='';
  get('projectKeyChoiceLabel').hidden=true;get('projectKeyChoice').innerHTML='<option value="">Choose an entry</option>';get('projectKeyFormTitle').textContent='Add key';
 };
 async function load(){
  try{
   const {keys}=await api(endpoint);if(!target.isConnected)return;
   const list=get('projectKeyList');
   const provider=key=>{try{return new URL(key.base_url).hostname;}catch{return 'Endpoint unavailable';}};
   list.innerHTML=keys.length?'<table><thead><tr><th>Label</th><th>Scope</th><th>Status</th><th>Last four</th><th>Updated</th><th>Actions</th></tr></thead><tbody>'+keys.map(key=>'<tr><td>'+esc(key.label)+'<br><small>'+esc(provider(key))+'</small></td><td>'+(key.scope==='platform'||!p?'Platform':'Feature')+'</td><td>'+(key.configured?'Configured':'Missing')+'</td><td>••••'+esc(key.last_four)+'</td><td>'+esc(new Date(key.updated_at).toLocaleString())+'</td><td>'+(p&&key.scope==='platform'?'Manage in Application settings':'<button type="button" data-key-edit="'+esc(key.id)+'">Edit / replace</button> <button type="button" data-key-delete="'+esc(key.id)+'">Delete</button>')+'</td></tr>').join('')+'</tbody></table>':'<p>No credentials yet. Add a provider key to use a hosted model.</p>';
   for(const cell of list.querySelectorAll('td'))cell.dataset.label=list.querySelectorAll('th')[cell.cellIndex].textContent;
   for(const button of list.querySelectorAll('[data-key-edit]'))button.onclick=()=>{
    const key=keys.find(key=>key.id===button.dataset.keyEdit);reset();editingId=key.id;
    get('projectKeyFormTitle').textContent='Edit / replace key';get('projectKeyLabel').value=key.label;get('projectKeyEndpoint').value=key.base_url;guard.open();
    status.textContent='Leave the key empty to keep the current credential. Replacing it for the same endpoint preserves approvals.';
   };
   for(const button of list.querySelectorAll('[data-key-delete]'))button.onclick=async()=>{
    button.disabled=true;
    try{
     const id=button.dataset.keyDelete,{agents}=await api(endpoint,{action:'affected',id});
     const names=agents.map(agent=>p?.agentRoles?.[agent]||agent);
     if(!confirm('Delete this key?'+(names.length?' These agents will show “key missing” and will not run: '+names.join(', ')+'.':' This cannot be undone.')))return;
     await api(endpoint,{action:'delete',id,confirmedAgents:agents});if(editingId===id)reset();get('keyFeedback').textContent='Key deleted.';await load();
    }catch(error){get('keyFeedback').textContent='Could not delete this key. Check its uses and retry.';}finally{button.disabled=false;}
   };
  }catch(error){if(target.isConnected){
   const list=get('projectKeyList'),retry=document.createElement('button');
   retry.textContent='Retry';retry.onclick=async()=>{
    retry.disabled=true;
    await load();
    if(target.isConnected&&!list.querySelector('button:not([data-key-edit],[data-key-delete])')){
     if(get('keyFeedback').textContent.startsWith('Key saved.'))get('keyFeedback').textContent='Key saved.';
     addCredential.focus();
    }
   };list.replaceChildren('Could not load credentials. ',retry);
  }}
 }
 const drawer=get('keyDrawer');
 const guard=window.AutoPMDesign.protectDrawer(drawer,()=>{
  reset();status.textContent='';get('projectKeySave').disabled=false;
 });
 addCredential.onclick=()=>{guard.open();get('projectKeyLabel').focus();};
 get('projectKeyFile').onchange=async event=>{
  const generation=++uploadGeneration;uploaded=null;get('projectKeySecret').value='';get('projectKeyChoiceLabel').hidden=true;
  const file=event.target.files[0];if(!file)return;drawer.dataset.imported='true';guard.sync();
  get('projectKeySave').disabled=true;
  try{
   const kind=/\.json$/i.test(file.name)?'json':/(^|\.)env$/i.test(file.name)?'env':/\.(txt|text)$/i.test(file.name)?'text':null;
   if(!kind||file.size>16384||!['','text/plain','application/json','text/x-env','application/x-env'].includes(file.type))throw Error('Use a text, .env or JSON file of at most 16 KiB.');
   const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
   if(generation!==uploadGeneration||!target.isConnected)return;
   const {candidates}=await api(endpoint,{action:'parse',text,kind});
   if(generation!==uploadGeneration||!target.isConnected)return;
   uploaded={text,kind};
   const choice=get('projectKeyChoice');choice.innerHTML='<option value="">Choose an entry</option>'+candidates.map(item=>'<option value="'+item.index+'">'+esc(item.name)+'</option>').join('');
   get('projectKeyChoiceLabel').hidden=candidates.length===1;
   status.textContent=candidates.length===1?'File ready. Save to store the key.':'Choose the entry to use, then save.';
  }catch{if(generation===uploadGeneration)status.textContent='Could not read the file. Use valid UTF-8 text, .env or JSON of at most 16 KiB.';}
  finally{if(generation===uploadGeneration){get('projectKeyFile').value='';get('projectKeySave').disabled=false;}}
 };
 get('projectKeySecret').oninput=()=>{
  if(drawer.hasAttribute('data-imported'))status.textContent='';
  drawer.removeAttribute('data-imported');++uploadGeneration;uploaded=null;get('projectKeyFile').value='';get('projectKeyChoiceLabel').hidden=true;get('projectKeySave').disabled=false;
 };
 get('projectKeySave').onclick=async()=>{
  const button=get('projectKeySave');button.disabled=get('projectKeyCancel').disabled=true;status.textContent='Saving key…';
  try{
   const body={action:'save',label:get('projectKeyLabel').value,base_url:get('projectKeyEndpoint').value};
   if(editingId)body.id=editingId;
   if(uploaded){
    const choice=get('projectKeyChoice');
    if(!get('projectKeyChoiceLabel').hidden&&choice.value===''){status.textContent='Choose which file entry to use.';choice.focus();return;}
    body.upload={...uploaded,...(choice.value===''?{}:{selection:Number(choice.value)})};
   }else if(get('projectKeySecret').value)body.key=get('projectKeySecret').value;
   guard.busy(true);
   await api(endpoint,body);
   guard.close();
   if(!target.isConnected)return;
   get('keyFeedback').textContent='Key saved.';
   await load();
   if(!target.isConnected)return;
   const retry=get('projectKeyList').querySelector('button:not([data-key-edit],[data-key-delete])');
   if(retry)get('keyFeedback').textContent='Key saved. Refresh the list to see the change.';
   if(!document.activeElement||document.activeElement===document.body)(retry||addCredential).focus();
  }catch{status.textContent='Could not save. Check the label, HTTPS endpoint and key, then retry.';}
  finally{guard.busy(false);button.disabled=get('projectKeyCancel').disabled=false;}
 };
 void load();
}

let modelHandoff;
window.addEventListener('autopm-session-changed',()=>{modelHandoff=null;});
const settingsPurpose={
 users:'Rename the workspace and manage user access.',
 'enterprise-guidelines':'Set shared defaults for new project and feature drafts. Projects can prioritize their own guidelines.',
 apikeys:'Store provider credentials for chat and other models across all projects.',
 services:'Choose how the workspace generates answers, searches documents and runs workflows.',
 profiles:'Set defaults for projects that inherit them. Project overrides and feature profiles stay independent.',
 knowledge:'Auto-RAG finds matching passages in indexed project documents to help answer questions.',
 integrations:'Choose a service to manage providers, credentials and access.',
 connections:'Check service availability and inspect failures before taking recovery action.',
 timeouts:'Set how long new operations can wait. Running work keeps its current limits.',
 cleanup:'Inspect storage usage, review eligible items and manage archived data.'
};
const settingsPage=()=>window.AutoPMDesign.settingsPages.find(page=>page.id===(location.hash.split('/')[1]==='general'?'users':location.hash.split('/')[1]||(session.admin?'users':'enterprise-guidelines')));
function settingsShell(id,runtime=false){
 const host=el('body');
 host.innerHTML='<div class="settingsWorkspace"><div id="appSettingsControls"><nav class="subtabs" aria-label="Settings pages"></nav><div class="settingsContent"></div></div></div>';
 const content=host.querySelector('.settingsContent');
 const heading=document.createElement('header');
 heading.className='prefHeader';
 heading.innerHTML='<div><h2>'+settingsPage().label+'</h2><p>'+settingsPurpose[id]+'</p></div><div class="prefActions"></div>';
 const actions=document.createElement('div');
 actions.className='settingsHeaderActions';
 actions.innerHTML='<div class="settingsButtonRow">'+(session.admin&&id!=='cleanup'?modelLaneRecoveryButton:'')+
  '<button type="button" id="appSettingsRefresh">Refresh Settings</button></div><p id="appSettingsRefreshStatus" role="status"></p>';
 heading.firstElementChild.append(heading.querySelector('.prefActions'));
 heading.append(actions);
 actions.querySelector('button#appSettingsRefresh').onclick=async event=>{
  if(runtime&&!['users','cleanup'].includes(id))return refreshAppSettings({loadCached:id!=='connections'});
  if(dirtySettings()&&!confirm('Discard unsaved changes and refresh settings?'))return;
  event.currentTarget.disabled=true;
  await route();
  if(settingsPage()?.id===id)el('appSettingsRefresh')?.focus();
 };
 content.before(heading);
 const column=document.createElement('div');
 column.className='prefColumn';
 content.before(column);column.append(heading,content);
 if(!runtime)content.innerHTML='<div class="settingsPage" id="settings-'+id+'"></div>';
 window.AutoPMDesign.groupSettings(host.querySelector('.subtabs'),session,id);
 return runtime?content:el('settings-'+id);
}
function renderIndependentSettings(page,workspace){
 const panel=settingsShell(page.id);
 switch(page.renderer){
  case 'integrations':return window.mountIntegrationManager(panel,session,api);
  case 'guidelines':return renderEnterpriseGuidelines(panel,workspace);
  case 'knowledge':return window.AutoPMFolderRag.renderSettings(panel);
  case 'timeouts':return window.AutoPMTimeoutSettings.render(panel,api);
  case 'keys':return renderProjectApiKeys(null,panel);
 }
}

function applyAppSettings(data){
 appSettings=data;
 users=data?.users||[];
 ragStatus=data?.rag||null;
}
function showSettingsSaveResult(saved){
 const notice=el('appSettingsSaveStatus');
 if(!notice)return;
 clearTimeout(notice.clearTimer);
 notice.classList.toggle('saveConfirmed',saved);
 notice.textContent=saved?'Settings saved.':el('status')?.textContent||'Unable to save settings.';
 if(saved)notice.clearTimer=setTimeout(()=>{notice.textContent='';notice.classList.remove('saveConfirmed');},2500);
}
async function refreshAppSettings({loadCached=false}={}){
 let controls=el('runtimeFields'),button=el('appSettingsRefresh'),notice=el('appSettingsRefreshStatus');
 if(!controls||controls.getAttribute('aria-busy')==='true'||!button||!notice)return;
 const seq=sequence;
 if(dirtySettings()&&!confirm('Discard unsaved changes and refresh settings?'))return;
 const restoreFocus=document.activeElement===button;
 function showRefresh(){
  controls.disabled=settingsPage()?.id!=='connections';
  button.disabled=true;
  controls.setAttribute('aria-busy','true');
  notice.innerHTML=progressIcon+'<span>Refreshing settings…</span>';
 }
 showRefresh();
 try{
  if(loadCached&&settingsPage().id!=='connections'){
   const cached=await api('settings?cached=1');
   if(seq!==sequence||!controls.isConnected)return;
   // A save can finish while its follow-up read is in flight.
   const saved=el('appSettingsSaveStatus')?.textContent==='Settings saved.';
   applyAppSettings(cached);
   renderAppSettings();
   if(saved)showSettingsSaveResult(true);
   if(restoreFocus)el('appSettingsRefresh').focus();
   return;
  }
  const data=await api('settings');
  if(seq!==sequence||!controls.isConnected)return;
  applyAppSettings(data);
  renderAppSettings();
  el('appSettingsRefreshStatus').textContent='Settings refreshed.';
  if(restoreFocus)el('appSettingsRefresh').focus();
 }catch(error){
  if(seq===sequence&&controls.isConnected)notice.textContent='Refresh failed. '+error.message;
 }finally{
  if(controls.isConnected){
   controls.disabled=!appSettings&&settingsPage()?.id!=='connections';
   controls.removeAttribute('aria-busy');
   button.disabled=false;
  }
 }
}
const modelLaneRecoveryButton='<button type="button" data-model-lane-recovery aria-haspopup="dialog">Reset Model Lane</button>';
document.addEventListener('click',event=>{
 if(event.target.closest('[data-model-lane-recovery]'))openModelLanePanel();
});

function showModelLaneAlert(){
 if(el('modelLaneAlert'))return;
 const alert=document.createElement('div');
 alert.id='modelLaneAlert';
 alert.innerHTML='<span role="status">The local model lane is quarantined.</span>'+modelLaneRecoveryButton;
 el('status').after(alert);
}

function openModelLanePanel(){
 const dialog=document.createElement('dialog');
 dialog.className='wpDrawer';
 dialog.setAttribute('aria-labelledby','modelLanePanelTitle');
 dialog.innerHTML='<header class="wpEvidenceHeader"><h2 id="modelLanePanelTitle">Model lane recovery</h2>'+
  '<form method="dialog"><button autofocus>Close</button></form></header>'+
  (session?.admin?modelLaneControls():'<p>A Workspace administrator can reset the model lane. Ask them to verify the affected runtime, then retry.</p>');
 document.body.append(dialog);
 dialog.addEventListener('close',()=>dialog.remove(),{once:true});
 dialog.showModal();
 if(session?.admin)void bindModelLane(dialog.querySelector('.modelLaneControl'))();
}

function modelLaneControls(){
 return '<div class="modelLaneControl"><div class="modelLaneHeading"><div><h3>Local model lane</h3>'+
   '<p data-lane="modelLaneStatus" role="status">Checking model lane…</p></div>'+
   '<button type="button" data-lane="checkModelLane">Check lane</button></div>'+
   '<form data-lane="recoverModelLane" hidden><p class="muted">Workspace will restart Ollama and verify that the old processes have exited.</p>'+
   '<label><input class="check" name="confirmed" type="checkbox" required> Other Ollama clients are paused.</label>'+
   '<button class="primary" type="submit">Restart Ollama and reset lane</button></form>'+
   '<details data-lane="verifyModelLane" hidden><summary>Verify a model</summary><form data-lane="verifyModelLaneForm">'+
   '<label>Verification model<select data-lane="laneVerificationModel" required><option value="">Choose a local model</option></select></label>'+
   '<button type="submit">Run verification</button><p data-lane="laneVerificationStatus" role="status"></p></form></details></div>';
}

function bindModelLane(control){
 const laneStatus=control.querySelector('[data-lane=modelLaneStatus]'),laneForm=control.querySelector('[data-lane=recoverModelLane]'),laneCheck=control.querySelector('[data-lane=checkModelLane]');
 let lane=null,laneBusy=false;
 const laneVerifier=control.querySelector('[data-lane=verifyModelLane]'),verificationForm=control.querySelector('[data-lane=verifyModelLaneForm]');
 const verificationModel=control.querySelector('[data-lane=laneVerificationModel]'),verificationStatus=control.querySelector('[data-lane=laneVerificationStatus]');
 const verifyButton=verificationForm.querySelector('button');
 const verificationPreference='autopm.lane-verification-model';
 let loadingModels=false,verificationBusy=false;
 laneVerifier.ontoggle=async()=>{
  if(!laneVerifier.open||loadingModels||verificationModel.options.length>1)return;
  loadingModels=verificationModel.disabled=verifyButton.disabled=true;
  verificationStatus.textContent='Loading local models…';
  try{
   const {models,notice}=await api('models?provider=ollama');
   verificationModel.replaceChildren(new Option('Choose a local model',''),...models.map(model=>new Option(model,model)));
   try{
    const remembered=localStorage.getItem(verificationPreference);
    if(models.includes(remembered))verificationModel.value=remembered;
   }catch{}
   verificationStatus.textContent=notice||'';
  }catch(error){verificationStatus.textContent=error.message;}
  finally{
   loadingModels=verificationModel.disabled=false;
   verifyButton.disabled=!verificationModel.value;
  }
 };
 verifyButton.disabled=true;
 verificationModel.onchange=()=>{
  verifyButton.disabled=!verificationModel.value;
  try{localStorage.setItem(verificationPreference,verificationModel.value);}catch{}
 };
 verificationForm.onsubmit=async event=>{
  event.preventDefault();
  const model=verificationModel.value;
  if(verificationBusy||laneVerifier.hidden||!model)return;
  verificationBusy=verificationModel.disabled=verifyButton.disabled=true;
  verificationStatus.textContent='Running a short inference with '+model+'…';
  try{
   await api('settings/model-lane',{action:'verify',model});
   verificationStatus.textContent=model+' completed a short inference through the broker.';
  }catch(error){verificationStatus.textContent=error.message;}
  finally{
   verificationBusy=verificationModel.disabled=verifyButton.disabled=false;
   await checkLane();
  }
 };
 function drawLane(state){
  lane=state;
  laneStatus.closest('.modelLaneControl').dataset.state=state.state;
  laneForm.hidden=state.state!=='quarantined'||!state.canReset;
  laneVerifier.hidden=!['idle','owned'].includes(state.state);
  if(['idle','owned'].includes(state.state))el('modelLaneAlert')?.remove();
  const labels={idle:'Available',owned:'Inference in progress',quarantined:'Quarantined',disabled:'Broker disabled',unavailable:'Lane unavailable'};
  laneStatus.textContent=(labels[state.state]||'Lane unavailable')+
   (state.quarantinedAt?' since '+new Date(state.quarantinedAt).toLocaleString():'')+
   (state.errorCode?' · '+state.errorCode.replaceAll('_',' '):'')+
   (state.state==='quarantined'&&!state.canReset?' · '+(state.resetUnavailableReason||'Automatic reset is unavailable. Contact your Workspace operator to recover Ollama.'):'');
 }
 async function checkLane(){
  if(laneBusy)return;
  laneBusy=laneCheck.disabled=true;
  laneForm.hidden=true;
  laneForm.reset();
  laneStatus.textContent='Checking model lane…';
  try{drawLane(await api('settings/model-lane'));}
  catch(error){laneStatus.textContent=error.message;}
  finally{laneBusy=laneCheck.disabled=false;}
 }
 laneCheck.onclick=checkLane;
 laneForm.onsubmit=async event=>{
  event.preventDefault();
  if(laneBusy||lane?.state!=='quarantined')return;
  const fields=new FormData(laneForm);
  laneBusy=laneCheck.disabled=event.submitter.disabled=true;
  laneStatus.textContent='Restarting Ollama and verifying recovery…';
  try{
   drawLane(await api('settings/model-lane',{
    generation:lane.generation,callId:lane.callId,
    confirmed:fields.has('confirmed'),
   }));
   laneForm.reset();
   laneStatus.textContent+=' · Lane reset. Use Verify a model to test the model you plan to run.';
  }catch(error){
   laneStatus.textContent=error.message;
   if(error.status===409)laneForm.hidden=true;
  }finally{laneBusy=laneCheck.disabled=event.submitter.disabled=false;}
 };
 return checkLane;
}

function bindRetention(panel){
 const fields=[
  ['n8nDays','n8n execution history','days',1,365,3],
  ['n8nCount','n8n execution limit','runs',100,1000000,5000],
  ['langfuseDays','Langfuse private traces','days',3,365,7],
  ['langfuseLogs','Langfuse ClickHouse diagnostics','days',1,365,3],
  ['signozLogs','SigNoz ClickHouse diagnostics','days',1,365,3],
  ['dockerDays','Stopped disposable Docker jobs','days',1,365,3]
 ];
 const send=body=>api('settings/storage-review',{kind:'retention',...body});
 const groups=[
  ['n8n','Set both limits or leave both blank. The first limit reached applies after restart.',['Execution history','Execution limit']],
  ['Langfuse','Bookmarked and public traces are excluded. Diagnostics cover internal ClickHouse logs.',['Private traces','ClickHouse diagnostics']],
  ['SigNoz','Manage application logs, traces and metrics in SigNoz under Settings → Workspace.',['ClickHouse diagnostics']],
  ['Docker','Daily cleanup only removes stopped disposable jobs without mounts. Images, volumes and rollback copies stay in place.',['Stopped jobs']]
 ];
 const paths=[
  'M4 12a8 8 0 1 0 3-6L4 9m0-5v5h5m3-2v5l3 2',
  'M5 6h14M5 12h14M5 18h14M9 4v4m6 2v4m-5 2v4',
  'M3 12h5l3-8 4 16 3-8h3',
  'M5 4h14v16H5zM9 8h6m-6 4h6m-6 4h3',
  'M4 19V9m5 10V4m6 15v-7m5 7V7',
  'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4'
 ];
 let index=0;
 panel.innerHTML=`<div class="retentionTop">
   <header><h3>Data retention</h3><button type="button" data-reload aria-label="Reload retention" title="Reload retention"><svg viewBox="0 0 24 24"><path d="M20 6v6h-6 M20 12a8 8 0 1 0-2 5"/></svg></button><button type="button" data-close-retention aria-label="Close" autofocus><svg viewBox="0 0 24 24"><path d="M6 6l12 12M6 18L18 6"/></svg></button></header>
   <div class="retentionTabs" role="group" aria-label="Retention settings">
    <button type="button" data-pane="limits" aria-pressed="true">Limits</button>
    <button type="button" data-pane="results" aria-pressed="false">Activity</button>
    <button type="button" data-pane="rollback" aria-pressed="false">Docker rollback</button>
   </div></div>
  <div class="retentionBody">
   <div data-view="limits">
   <div class="policyIntro"><h4>Retention policies</h4><button type="button" data-suggest disabled>Use suggested limits</button></div>
   <p>Applies to all projects. Blank limits use the service defaults.</p>
   <fieldset class="retentionLimits" disabled>
    ${groups.map(([service,hint,labels],group)=>labels.map(label=>{
       const [id,,unit,min,max]=fields[index];
       return `<div class="policyRow" data-service="${group}">
        <button type="button" aria-expanded="false" aria-controls="hint-${id}" data-explain>
         <span class="policyIcon"><svg viewBox="0 0 24 24"><path d="${paths[index++]}"/></svg></span>
         <span class="policyText"><strong>${label}</strong><small>${service}</small></span>
         <svg class="policyArrow" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>
        </button>
        <span class="limitValue"><input aria-label="${service} ${label} in ${unit}" name="${id}" type="number" step="1" min="${min}" max="${max}" placeholder="Default"><span>${unit}</span></span>
        <p hidden id="hint-${id}">${hint} Range ${min.toLocaleString('en-US')}–${max.toLocaleString('en-US')} ${unit}.</p>
       </div>`;
    }).join('')).join('')}
   </fieldset>
   </div><div data-view="results" hidden><h4>Last cleanup results</h4>${fields.map(([id,label])=>`<p><strong>${label}</strong><br><span data-last="${id}"></span></p>`).join('')}</div>
   <div data-view="rollback" hidden><h4>Review old Docker rollback containers</h4>
    <p>Keep the two most recent stopped copies of each service. Removing a container deletes its writable files. Volumes and images stay in place.</p>
    <label>Stopped for at least<span class="limitValue"><input data-age type="number" min="1" max="365" value="7" required><span>days</span></span></label>
    <div class="prefToolbar"><button type="button" data-preview-old>Preview containers</button><button type="button" class="danger" data-remove-old hidden></button></div>
    <p data-old-status role="status"></p><ol data-names></ol>
   </div>
  </div>
  <footer><span data-result role="status"></span>
   <div class="policySave"><p><svg viewBox="0 0 24 24"><path d="M12 3L2 21h20L12 3zm0 6v5m0 3v.2"/></svg>Saving may permanently delete older history.</p>
   <button type="button" data-apply class="primary" disabled>Save retention</button></div></footer>`;
 for(const toggle of panel.querySelectorAll('[data-explain]'))toggle.onclick=()=>{
  const hint=toggle.parentElement.querySelector('p');
  hint.hidden=!hint.hidden;
  toggle.setAttribute('aria-expanded',String(!hint.hidden));
 };
 const get=s=>panel.querySelector(s),field=id=>get('[name="'+id+'"]');
 for(const tab of panel.querySelectorAll('[data-pane]'))tab.onclick=()=>{
  for(const button of panel.querySelectorAll('[data-pane]'))button.setAttribute('aria-pressed',String(tab===button));
  for(const view of panel.querySelectorAll('[data-view]'))view.hidden=view.dataset.view!==tab.dataset.pane;
  get('footer').hidden=tab.dataset.pane!=='limits';
  get('.retentionBody').scrollTop=0;
 };
 const drawer=panel.closest('dialog');
 drawer.parentElement.querySelector('[data-open-retention]').onclick=()=>drawer.showModal();
 get('[data-close-retention]').onclick=()=>drawer.close();
 const status=get('[data-result]'),form=get('fieldset'),reload=get('[data-reload]');
 let current;
 function draw(data){
  current=data;
  for(const [id] of fields){
   field(id).value=data.values[id]??'';
   const last=data.results[id];
   get('[data-last="'+id+'"]').textContent=last?new Date(last.time*1000).toLocaleString()+' · '+last.message:
    data.values[id]!=null&&id!=='n8nCount'?'Scheduled. Reload to check the result.':'No result recorded.';
  }
  get('[data-suggest]').disabled=get('[data-apply]').disabled=form.disabled=false;
 }
 reload.onclick=async()=>{
  get('[data-suggest]').disabled=get('[data-apply]').disabled=form.disabled=reload.disabled=true;
  status.textContent='Checking retention…';
  try{draw(await send({action:'read'}));status.textContent='';}
  catch(error){status.textContent=error.message;}
  finally{reload.disabled=false;}
 };
 get('[data-suggest]').onclick=()=>{
  for(const [id,,,,,suggestion] of fields)field(id).value=suggestion;
  status.textContent='Suggested limits are ready to review. Nothing has been saved.';
 };
 get('[data-apply]').onclick=async()=>{
  const values={},changes=[];
  for(const [id,label,unit] of fields){
   const input=field(id);
   if(!input.reportValidity())return;
   values[id]=input.value===''?null:input.valueAsNumber;
   if(values[id]!==current.values[id])changes.push(label+' → '+(values[id]==null?'Unmanaged':values[id]+' '+unit));
  }
  if((values.n8nDays==null)!==(values.n8nCount==null)){status.textContent='Set or clear both n8n limits.';return;}
  if(!changes.length){status.textContent='No changes to save.';return;}
  if(!confirm('Apply these limits to the whole installation? Cleanup may begin immediately and permanently delete older data. n8n changes take effect after restart.\n\n'+changes.join('\n')))return;
  get('[data-suggest]').disabled=get('[data-apply]').disabled=form.disabled=reload.disabled=true;
  try{
   draw(await send({action:'save',revision:current.revision,values,confirm:'APPLY'}));
   status.textContent='Retention saved. Reload to see cleanup results.';
  }catch(error){status.textContent=error.message;}
  finally{get('[data-suggest]').disabled=get('[data-apply]').disabled=form.disabled=reload.disabled=false;}
 };
 const age=get('[data-age]'),scan=get('[data-preview-old]'),remove=get('[data-remove-old]'),names=get('[data-names]'),info=get('[data-old-status]');
 let preview;
 function clear(){preview=null;remove.hidden=true;names.replaceChildren();info.textContent='';}
 age.oninput=clear;
 scan.onclick=async()=>{
  if(!age.reportValidity())return;
  clear();age.disabled=scan.disabled=true;info.textContent='Checking stopped containers…';
  try{
   const data=await send({action:'previewOld',days:age.valueAsNumber});
   preview=data.preview;
   const batch=data.names.slice(0,25);
   for(const name of batch){const li=document.createElement('li');li.textContent=name;names.append(li);}
   info.textContent=data.names.length+' eligible. '+batch.length+' listed for this batch.';
   remove.hidden=!batch.length;remove.textContent='Remove listed containers ('+batch.length+')';
  }catch(error){info.textContent=error.message;}
  finally{age.disabled=scan.disabled=false;}
 };
 remove.onclick=async()=>{
  if(!preview||prompt('Permanently remove the listed stopped containers and their writable files? Type REMOVE to continue.')!=='REMOVE')return;
  age.disabled=scan.disabled=remove.disabled=true;
  try{
   const request={action:'removeOld',days:age.valueAsNumber,preview,confirm:'REMOVE'};
   clear();
   const data=await send(request);
   info.textContent=data.removed+' containers removed. Preview again to review remaining containers.';
  }catch(error){info.textContent=error.message;}
  finally{age.disabled=scan.disabled=remove.disabled=false;}
 };
 void reload.onclick();
}

function bindStorageReview(panel){
 const find=name=>panel.querySelector('[data-'+name+']');
 const scan=find('scan'),archive=find('archive'),status=find('status'),measure=find('measure');
 const move=find('move'),restore=find('restore'),purge=find('purge');
 const search=find('search'),filter=find('filter'),sort=find('sort'),table=find('items');
 const categories=Array.from(find('scope').querySelectorAll('button'));
 const plans=[],errors=new Map(),pageSize=15;
 let active='images',archived=false,busy=false,page=0;
 const current=()=>plans.find(p=>p.kind===active);
 const selected=p=>Array.from(p.selection);
 const selectable=(p,i)=>p.enabled&&!i.protected&&['images','backups','wsl'].includes(p.kind);
 const eligible=(p,i)=>selectable(p,i)&&!i.override;
 const viewKey='storage-review-view-v1';
 function remember(kinds){
  try{sessionStorage.setItem(viewKey,JSON.stringify({active,archived,kinds}));}catch{}
 }
 const size=n=>!Number.isFinite(n)?'Unknown':n>=2**30?(n/2**30).toFixed(2)+' GiB':n>=2**20?(n/2**20).toFixed(1)+' MiB':Math.round(n/1024)+' KiB';
 const total=rows=>rows.reduce((n,i)=>n+(Number.isFinite(i.size)?i.size:0),0);
 const send=(kind,body)=>kind==='sessions'?api('settings/cleanup',body):api('settings/storage-review',{kind,...body});
 const columns={images:'Docker image',backups:'Backup file',wsl:'Backup or migration trial',models:'Model'};
 function reset(){
  plans.length=0;errors.clear();status.textContent='';clearFilters();
 }
 function clearFilters(){
  page=0;search.value='';filter.value='all';sort.value='size';
 }
 function render(){
  const p=current();
  const chosen=plans.flatMap(selected);
  const records=plans.find(x=>x.sessions&&x.include)?.count||0;
  const count=chosen.length+records;
  for(const btn of categories){
   const plan=plans.find(x=>x.kind===btn.value);
   btn.disabled=busy||archived&&btn.value==='models';
   btn.setAttribute('data-selected',String(!!(plan?.include||plan?.selection.size)));
   btn.setAttribute('aria-pressed',String(active===btn.value&&(!!plan||busy)));
   btn.querySelector('small').textContent=plan?(plan.sessions?plan.count+' records':
    (plan.items.some(i=>Number.isFinite(i.size))||!plan.items.length?size(total(plan.items)):'Unknown')+' · '+plan.items.length+' items'):
    errors.has(btn.value)?'Unavailable':archived&&btn.value==='models'?'No archive':btn.dataset.hint;
  }
  scan.disabled=archive.disabled=find('refresh').disabled=busy;
  archive.setAttribute('aria-pressed',String(archived));
  archive.textContent=archived?'Back to inventory':'Open archive';
  measure.hidden=!p||active!=='images'||archived||!p.items.length;
  measure.disabled=busy;
  find('actions').hidden=!count;
  move.hidden=archived;restore.hidden=purge.hidden=!archived;
  move.disabled=restore.disabled=purge.disabled=busy||!count;
  find('selection').textContent=[chosen.length?chosen.length+' selected · '+size(total(chosen)):'',records?records+' sign-in records':''].filter(Boolean).join(' + ')||'Nothing selected';
  find('clear').hidden=!count;
  find('clear').disabled=busy;
  find('inventory').hidden=!p;
  find('empty').hidden=!!p||busy;
  find('empty').textContent=errors.get(active)||'Choose a category to inspect its contents or scan all categories for a full inventory.';
  if(!p){
   find('include').checked=false;
   find('include').disabled=true;
   table.replaceChildren();
   return;
  }
  find('title').textContent=(archived?'Archive / ':'')+p.title;
  find('tools').hidden=find('pager').hidden=table.hidden=p.sessions;
  find('session').hidden=!p.sessions;
  const summary=find('summary'),notice=find('notice');
  if(p.sessions){
   find('distribution').hidden=true;
   summary.textContent=p.count+' expired sign-in records';
   notice.textContent=(archived?'Restoring records does not renew access.':'Only your expired sign-ins are included.')+' Up to 500 records per batch. Preview expires in five minutes.';
   find('include').disabled=busy||!p.count;
   find('include').checked=!!p.include;
   table.replaceChildren();return;
  }
  const available=p.items.filter(i=>eligible(p,i));
  const unknown=p.items.filter(i=>!Number.isFinite(i.size)).length;
  const overrides=p.items.filter(i=>selectable(p,i)&&i.override).length;
  summary.textContent=available.length+' eligible · '+(overrides?overrides+' admin override · ':'')+(p.items.length-available.length-overrides)+' protected'+
   (unknown?' · '+unknown+' unknown sizes':'')+(p.selection.size?' · '+p.selection.size+' selected':'');
  notice.textContent=p.kind==='models'?'Read-only. '+(p.activityKnown?'Local activity sampled.':'Local activity unavailable.')+' '+(p.issues||0)+' manifest issues. Shared files count once.':
   !p.enabled?'Read-only on this host. Auto-PM cannot verify exclusive ownership and '+(active==='images'?'rollback dependencies.':'an independent recovery copy.'):
   archived?'Restoring returns items to their original location. Permanent deletion cannot be undone.':'Archiving keeps items on disk until you permanently delete them.';
  if(overrides)notice.textContent+=' Bulk selection includes all matching pages. Confirm ownership and recovery before continuing.';
  if(p.sizes){
   const measured=p.items.filter(i=>Number.isFinite(p.sizes[i.id]));
   notice.textContent+=' Unique layers: '+(measured.length?size(measured.reduce((n,i)=>n+p.sizes[i.id],0)):'unknown')+
    ' across '+measured.length+' measured images. Actual recovery may differ.';
  }
  const category=item=>eligible(p,item)?'Eligible':selectable(p,item)&&item.override?'Admin override':active==='models'?item.flag||'Unknown':
   item.flag==='Shared'?'Shared':['Rebuildable','Review'].includes(item.flag)?'Needs verification':'Protected';
  const groups=new Map();
  for(const item of p.items){
   const key=category(item);
   groups.set(key,(groups.get(key)||0)+(item.size||0));
  }
  const distribution=find('distribution');
  if(filter.options){
   const previous=filter.value;
   filter.replaceChildren(new Option('All statuses','all'));
   for(const name of groups.keys())filter.add(new Option(name,name));
   filter.value=groups.has(previous)?previous:'all';
  }
  distribution.replaceChildren();
  distribution.hidden=groups.size<2||!total(p.items);
  if(!distribution.hidden){
   const track=document.createElement('div'),legend=document.createElement('div');
   const colors=['var(--accent)','#16867d','#9370c4','#b67821','#637794','#bb5873'];
   let index=0;
   for(const [label,n] of groups){
    const segment=document.createElement('i'),key=document.createElement('span');
    const color=colors[index++%colors.length];
    segment.style.flexGrow=String(n);
    segment.style.background=color;
    key.style.setProperty('--swatch',color);
    key.textContent=label+' · '+size(n);
    track.append(segment);legend.append(key);
   }
   distribution.append(track,legend);
  }
  const q=search.value.toLowerCase().trim();
  const rows=p.items.filter(i=>(filter.value==='all'||category(i)===filter.value)&&
   [i.name,i.id,i.flag,i.protected,i.override,i.created,category(i)].join(' ').toLowerCase().includes(q));
  rows.sort((a,b)=>sort.value==='name'?a.name.localeCompare(b.name):sort.value==='date'?
   String(b.created||'').localeCompare(a.created||''):(b.size??-1)-(a.size??-1));
  function bindBulk(button,matches,label){
   button.hidden=!matches.length;
   button.disabled=busy;
   const remove=matches.every(i=>p.selection.has(i));
   button.textContent=(remove?'Deselect ':'Select all ')+label+' ('+matches.length+')';
   button.onclick=()=>{
    for(const i of matches)if(remove)p.selection.delete(i);else p.selection.add(i);
    render();button.focus();
   };
  }
  bindBulk(find('bulk'),rows.filter(i=>eligible(p,i)),'eligible');
  bindBulk(find('bulk-overrides'),rows.filter(i=>selectable(p,i)&&i.override),'admin overrides');
  page=Math.min(page,Math.max(0,Math.ceil(rows.length/pageSize)-1));
  const start=page*pageSize;
  find('range').textContent=rows.length?(start+1)+'–'+Math.min(start+pageSize,rows.length)+' of '+rows.length:'No matching items';
  find('prev').disabled=!page;find('next').disabled=start+pageSize>=rows.length;
  table.replaceChildren();
  table.setAttribute('aria-label',p.title);
  table.hidden=!rows.length;
  if(!rows.length)return;
  const header=table.createTHead().insertRow();
  for(const label of [columns[active],active==='models'?'Activity':'Status',active==='wsl'?'Allocated':active==='images'?'Logical size':'Size']){
   const cell=document.createElement('th');cell.scope='col';cell.textContent=label;header.append(cell);
  }
  const body=table.createTBody();
  for(const item of rows.slice(start,start+pageSize)){
   const row=body.insertRow(),name=row.insertCell(),state=row.insertCell(),bytes=row.insertCell();
   const label=document.createElement('label');
   if(selectable(p,item)){
    const box=document.createElement('input');
    box.type='checkbox';box.checked=p.selection.has(item);box.disabled=busy;
    box.onchange=()=>{
     if(box.checked)p.selection.add(item);else p.selection.delete(item);
     const index=row.sectionRowIndex;
     render();table.tBodies[0]?.rows[index]?.querySelector('input')?.focus({preventScroll:true});
    };
    label.append(box);
   }
   label.append(item.name);name.append(label);
   const detail=document.createElement('small');
   detail.textContent=[item.created,item.files?item.files+' files':item.id?.split(':')[1]?.slice(0,12)].filter(Boolean).join(' · ');
   name.append(detail);
   const badge=document.createElement('span');
   badge.className=eligible(p,item)?'storageEligible':'storageProtected';
   badge.textContent=category(item);
   state.append(badge);
   if(item.protected||item.override){
    const reason=document.createElement('small');
    reason.textContent=String(item.protected||item.override).replace(badge.textContent+'  -  ','');
    state.append(reason);
   }
   bytes.textContent=size(item.size);
   if(Number.isFinite(p.sizes?.[item.id])){
    const unique=document.createElement('small');unique.textContent=size(p.sizes[item.id])+' unique';bytes.append(unique);
   }
  }
 }
 async function load(buttons,mode){
  if(busy)return;
  const replaceAll=mode!==archived||buttons.length>1;
  const affected=plans.filter(p=>replaceAll||p.kind===buttons[0].value);
  if(affected.some(p=>p.include||p.selection.size)&&
   !window.confirm(replaceAll?'Clear the current selection and load a new inventory?':'Clear this category’s selection and refresh it?'))return;
  if(replaceAll)reset();
  else{
   const index=plans.findIndex(p=>p.kind===buttons[0].value);
   if(index>=0)plans.splice(index,1);
  }
  if(buttons.length===1)active=buttons[0].value;
  archived=mode;busy=true;clearFilters();
  remember([...new Set([...plans.map(p=>p.kind),...buttons.map(b=>b.value)])]);
  render();
  for(const btn of [...buttons].sort((a,b)=>Number(b.value===active)-Number(a.value===active))){
   const kind=btn.value,title=btn.querySelector('span').textContent;
   if(archived&&kind==='models')continue;
   status.textContent='Checking '+title+'…';errors.delete(kind);
   try{
    const data=await send(kind,{action:archived?'archived':'preview'});
    plans.push({...data,kind,title,archived,sessions:kind==='sessions',items:data.items||[],selection:new Set()});
   }catch(error){errors.set(kind,error.message);}
   render();
  }
  busy=false;status.textContent=errors.size?'Unavailable categories: '+categories.filter(b=>errors.has(b.value)).map(b=>b.querySelector('span').textContent).join(', '):'';
  render();
 }
 const button=()=>categories.find(b=>b.value===active);
 for(const btn of categories)btn.onclick=()=>{
  active=btn.value;clearFilters();status.textContent='';
  if(current()){remember(plans.map(p=>p.kind));render();}else return load([btn],archived);
 };
 scan.onclick=()=>load(categories,archived);
 archive.onclick=()=>{
  return load([active==='models'?categories[0]:button()],!archived);
 };
 find('refresh').onclick=()=>load([button()],archived);
 function turnPage(delta){
  page+=delta;render();
  find('tools').scrollIntoView({block:'start'});
  search.focus({preventScroll:true});
 }
 find('prev').onclick=()=>turnPage(-1);
 find('next').onclick=()=>turnPage(1);
 search.oninput=filter.onchange=sort.onchange=()=>{page=0;render();};
 find('include').onchange=event=>{current().include=event.target.checked;render();};
 find('clear').onclick=()=>{for(const p of plans){p.selection.clear();p.include=false;}render();};
 measure.onclick=async()=>{
  const plan=current();
  if(busy||!plan||measure.hidden)return;
  busy=true;render();status.textContent='Measuring Docker layers…';
  try{
   plan.sizes=(await send(plan.kind,{action:'measure',preview:plan.preview})).sizes;
   status.textContent='';
  }catch(error){status.textContent=error.message;}
  finally{busy=false;render();}
 };
 async function change(action){
  if(busy||move.disabled)return;
  const jobs=[];
  for(const plan of plans){
   const {kind,title,sessions,count,preview,archived}=plan;
   if(archived!==(action!=='archive'))continue;
   const chosen=selected(plan);
   if(sessions?!plan.include||!count:!plan.enabled||!chosen.length||chosen.some(i=>i.protected))continue;
   const body={action,preview};
   if(!sessions){
    body.ids=chosen.map(item=>item.id);
    const overrides=chosen.filter(item=>item.override);
    if(overrides.length)body.overrideIds=overrides.map(i=>i.id);
   }
   const label=sessions?count+' expired sign-in records':chosen.map(i=>i.name+(i.override?' — '+i.override:'')).join('\n');
   jobs.push({kind,title,sessions,body,label});
  }
  if(!jobs.length)return;
  const overrides=jobs.reduce((n,j)=>n+(j.body.overrideIds?.length||0),0);
  const warning=overrides?'Admin override for '+overrides+' '+(overrides===1?'item':'items')+
   '. Confirm ownership, that no recovery depends on these items, and that all listed tags can be changed.\n\n':'';
  const names=warning+jobs.map(j=>j.title+(j.sessions?'':' ('+j.body.ids.length+')')+'\n'+j.label).join('\n\n');
  if(action==='purge'){
   if(window.prompt('After testing your installation, type DELETE to permanently delete these archived items. This cannot be undone.\n\n'+names)!=='DELETE')return;
   for(const job of jobs)job.body.consent='DELETE';
  }else if(!window.confirm((action==='archive'?'Move to Archive? Confirm no deployment or restore is using these items.':'Restore these items?')+'\n\n'+names))return;
  busy=true;reset();render();status.textContent='Rechecking your selection...';
  const reports=[];
  for(const {kind,title,sessions,body} of jobs){
   try{
    const result=await send(kind,body);
    const n=sessions?result.changed:result.changed.length;
    const verb={archive:'Archived',restore:'Restored',purge:'Permanently deleted'}[action];
    reports.push(title+' · '+verb+' '+n+(result.skipped?'. Skipped '+result.skipped+'. Scan again to check for conflicts.':'.'));
   }catch(error){reports.push(title+' · '+error.message);}
  }
  status.textContent=reports.join('\n')+
   (action==='archive'?' No space recovered. Test your installation, then open Archive to restore or delete.':action==='purge'?' Actual space recovered has not been measured.':'');
  busy=false;render();
 }
 move.onclick=()=>change('archive');restore.onclick=()=>change('restore');purge.onclick=()=>change('purge');
 render();
 // Only restore navigation. Inventory, permissions and preview tokens must be fresh.
 try{
  const saved=JSON.parse(sessionStorage.getItem(viewKey));
  const buttons=categories.filter(b=>saved?.kinds?.includes(b.value)&&!(saved.archived&&b.value==='models'));
  if(buttons.length){
   active=buttons.some(b=>b.value===saved.active)?saved.active:buttons[0].value;
   void load(buttons,saved.archived===true);
  }
 }catch{}
}
function renderAppSettings(){
 const b=el('body');if(!session.admin){b.innerHTML=section('Application access','Administrator access required.');return}
 const rt=appSettings?.runtime||{};
 const live=appSettings?.health||{};
 const serviceLabels={
  lifecyclePoll:'Lifecycle polling',
  postgres:'Workspace PostgreSQL',runnerSqlite:'Runner SQLite',n8nSqlite:'n8n SQLite',
  otelGateway:'OpenTelemetry gateway',signoz:'SigNoz',signozIngester:'SigNoz ingester',
  signozClickHouse:'SigNoz ClickHouse',signozPostgres:'SigNoz PostgreSQL',signozKeeper:'SigNoz Keeper',
  langfuse:'Langfuse',langfuseWorker:'Langfuse worker',langfusePostgres:'Langfuse PostgreSQL',
  langfuseClickHouse:'Langfuse ClickHouse',langfuseMinIO:'Langfuse MinIO',langfuseRedis:'Langfuse Redis',
  runnerTraceRelay:'Runner trace relay',n8nTraceRelay:'n8n trace relay',stackControl:'Host control',hostServices:'Windows helper supervisor',
  outlinePostgres:'Outline PostgreSQL',outlineRedis:'Outline Redis',openproject:'OpenProject',
  sandboxApi:'n8n sandbox API',sandboxRunner:'n8n sandbox runner',rag:'Auto-RAG',ddgs:'DDGS',degoog:'DeGoog',
 };
 const serviceLabel=name=>serviceLabels[name]||name.charAt(0).toUpperCase()+name.slice(1);
 const serviceGroups=[
  ['Core services',['workspace','ollama','n8n','lifecyclePoll','runner','hostServices','stackControl','sandboxApi','sandboxRunner']],
  ['Databases',['postgres','runnerSqlite','n8nSqlite','outlinePostgres','outlineRedis']],
  ['Integrations and search',['outline','openproject','ddgs','degoog','rag']],
  ['Tracing',['otelGateway','runnerTraceRelay','n8nTraceRelay','signoz','signozIngester','signozClickHouse','signozPostgres',
   'signozKeeper','langfuse','langfuseWorker','langfusePostgres','langfuseClickHouse','langfuseMinIO','langfuseRedis']],
 ];
 const serviceStatus=item=>(item.stale||item.detail?.includes('worker heartbeat is stale'))?'Stale':item.ok==null?'Unverified':item.ok?'Live':'Down';
 const services=live.services||{};
 const inventory=Object.entries(services);
 const knownServices=new Set(serviceGroups.flatMap(([,names])=>names));
 const extraServices=Object.keys(services).filter(name=>!knownServices.has(name));
 if(extraServices.length)serviceGroups.push(['Other services',extraServices]);
 const statusOptions=['All services','Down','Stale','Unverified','Live'];
 const summary=statusOptions.map((state,index)=>{
  const count=index===0?inventory.length:inventory.filter(([,item])=>serviceStatus(item)===state).length;
  return '<button type="button" data-health-filter="'+state+'" aria-pressed="'+(index===0)+'">'+
   '<span class="healthStatusDot" data-state="'+state+'"></span><span>'+state+'</span><strong>'+count+'</strong></button>';
 }).join('');
 const serviceGroupsHtml=serviceGroups.map(([group,names])=>{
  const rows=names.filter(name=>Object.hasOwn(services,name)).map(name=>{
   const item=services[name],state=serviceStatus(item),label=serviceLabel(name);
   const detail=item.error||item.detail||(item.status?'HTTP '+item.status:'');
   return '<li class="serviceHealthRow" data-health-service="'+esc(name)+'">'+
    '<button type="button" class="serviceHealthButton" data-service-recovery="'+esc(name)+'" aria-haspopup="dialog">'+
    '<span class="serviceHealthName"><strong>'+esc(label)+'</strong>'+
    (state==='Down'?'<small>Open details for recovery options</small>':state==='Unverified'?'<small>Refresh to check this service</small>':'')+'</span>'+
    (item.ms==null?'':'<span class="serviceLatency">'+esc(item.ms)+' ms</span>')+
    '<span class="serviceState" data-state="'+state+'"><span class="healthStatusDot"></span>'+state+'</span>'+
    '<span class="serviceArrow" aria-hidden="true">›</span></button></li>';
  }).join('');
  return rows?'<div class="serviceHealthGroup" data-health-group><h3>'+group+'</h3><ul>'+rows+'</ul></div>':'';
 }).join('');
 const settingsRow=(title,description,control,id)=>'<div class="settingsRow"><div class="settingsRowInfo">'+(id?'<label for="'+id+'">'+title+'</label>':'<h4>'+title+'</h4>')+'<p class="settingsFieldHint">'+description+'</p></div><div class="settingsRowControl">'+control+'</div></div>';
 const settingsInput=(id,value,type='text',placeholder='')=>'<input id="'+id+'" type="'+type+'" value="'+esc(value||'')+'"'+(type==='password'?' autocomplete="new-password"':'')+(placeholder?' placeholder="'+esc(placeholder)+'"':'')+'>';
 const renderers={
  general:()=>'<section class="prefCard workspaceDetails">'+
   settingsRow('Workspace name','Shown to everyone in the header. Up to 80 characters.','<input id="workspaceTitle" required maxlength="80" value="'+esc(appSettings?.title??session.title??'Auto-PM')+'">','workspaceTitle')+
   (appSettings?.require_login===false||session.require_login===false?'<p role="alert">Renaming is unavailable. Ask the installation administrator to restore required sign-in.</p>':'')+
   '<footer class="settingsSaveBar"><h3>Workspace details</h3><button type="button" id="discardGeneral">Discard</button>'+btn('general','Save changes',true)+'</footer></section>',
  services:()=>'<section class="prefCard modelSettings">'+
   '<div class="modelSections"><section><h3>Chat</h3>'+
   settingsRow('Chat provider / API key','Choose Local Models or a saved paid-provider key.','<select id="chatKeyId"><option value="">Local Models</option></select><a href="#settings/apikeys" data-key-handoff>Add a key for hosted chat</a><p id="chatProviderStatus" role="status"></p>','chatKeyId')+
   settingsRow('Chat model','Default for generation and project conversations. Projects can override it.',settingsInput('chatModel',rt.chatModel,'text','Enter the provider’s exact model name'),'chatModel')+
   settingsRow('Chat prompts','View or edit the instructions and read-only rules used for project conversations.','<button type="button" id="systemChatPrompts">View / edit chat prompts</button>')+
   '</section><section><h3>Document search</h3>'+
   settingsRow('Embedding model','Document search uses Ollama even with a hosted chat model.',settingsInput('embedModel',rt.embedModel),'embedModel')+
   '<h3>Local models</h3>'+
   settingsRow('Download local model','Downloads start immediately. Enter an Ollama tag such as qwen3:4b.',
    '<input id="localModelTag" aria-label="Model tag" placeholder="Model name:tag" maxlength="150"><button type="button" id="downloadLocalModel">Download model</button><progress id="localModelDownloadProgress" aria-label="Model download progress" max="100" hidden></progress><p id="localModelDownloadStatus" role="status"></p>')+
   settingsRow('Local runtime and inventory','Configure inference and manage installed Ollama models.','<button type="button" id="openInventory" aria-haspopup="dialog" aria-controls="modelInventory">Manage models</button>')+
   '</section>'+
   '<section><h3>Workflow connections</h3>'+settingsRow('n8n address','Runs the workspace automation workflows.',settingsInput('n8nUrl',rt.n8nUrl,'url'),'n8nUrl')+
   settingsRow('Runner address','Runs development and quality-check tasks.',settingsInput('runnerUrl',rt.runnerUrl,'url'),'runnerUrl')+
   settingsRow('Runner token','Leave blank to keep the saved token.',settingsInput('runnerToken','','password',rt.secrets?.runnerToken?.set?'Token saved':'Enter token'),'runnerToken')+'</section>'+
   '<section><h3>Web research</h3>'+settingsRow('DuckDuckGo search address','Search service used during research.',settingsInput('ddgsUrl',rt.ddgsUrl,'url'),'ddgsUrl')+
   settingsRow('DeGoog address','Additional search provider connection.',settingsInput('degoogUrl',rt.degoogUrl,'url'),'degoogUrl')+
   settingsRow('DeGoog API key','Leave blank to keep the saved key.',settingsInput('degoogApiKey','','password',rt.secrets?.degoogApiKey?.set?'Key saved':'Optional'),'degoogApiKey')+'</section></div><nav class="modelLinks" aria-label="Related settings"><a href="#settings/integrations">Integrations Manager</a><a href="#settings/connections">Service status</a></nav>'+
   '<dialog class="wpDrawer" id="modelInventory" aria-labelledby="inventoryTitle">'+
   '<header><h2 id="inventoryTitle">Local runtime and inventory</h2><button type="button" id="closeInventory" aria-label="Close local inventory">Close</button></header>'+
   '<div class="inventoryBody"><section><h3>Runtime settings</h3>'+
   settingsRow('Inference runtime','For local generation across projects. Embeddings stay on Ollama.','<select id="inferenceRuntime"><option value="ollama">Ollama</option><option value="llama.cpp"'+(rt.inferenceRuntime==='llama.cpp'?' selected':'')+'>llama.cpp</option></select>','inferenceRuntime')+
   settingsRow('Ollama address','Inventory and embedding service.',settingsInput('ollamaUrl',rt.ollamaUrl,'url'),'ollamaUrl')+
   '</section><section><div class="inventoryHeading"><h3>Installed models</h3><button type="button" id="reuseLocalModels">Scan and register</button></div>'+
   '<p>Scans the saved Ollama address and immediately registers compatible models without copying files. The broker needs llama-server.</p>'+
   '<p id="reuseStatus" role="status"></p><input type="search" id="inventorySearch" placeholder="Search models" aria-label="Search models" hidden><div id="inventoryResults"></div></section></div>'+
   '<footer><span>Use Save Changes on Models and services to save runtime edits.</span><button type="button" class="primary" id="inventoryDone">Done</button></footer></dialog>'+
   '<footer class="settingsSaveBar"><h3>Model and service connections</h3><button id="discardServices">Discard</button>'+btn('runtime','Save models and connections',true)+'</footer>'+
   '</section>',
  profiles:()=>'<section class="settingsPage">'+
   '<div class="profileDefaultsSection">'+
   settingsRow('Parallel model requests','Global limit of 1 to 4 simultaneous requests. Projects cannot override it.','<input id="modelParallelism" type="number" min="1" max="4" value="'+esc(rt.modelParallelism??1)+'">','modelParallelism')+
   '<div class="settingsInlineAction"><p>Preview 16,384 context tokens, one revision, one repair and four research calls. Save to apply or discard to return to saved values.</p><button type="button" id="fastUatSystem">Use quick test defaults</button></div>'+executionSettingsFields('systemExec-',rt.executionSettings,{maxResearchCalls:rt.maxResearchCalls,researchCacheTtlDays:rt.researchCacheTtlDays})+
   '<footer class="settingsSaveBar"><button type="button" id="discardProfile">Discard</button>'+btn('saveExecutionSettings','Save default profile',true)+'</footer></div></section>',
  cleanup:()=>`<dialog id="retentionDrawer" aria-label="Data retention"><section class="prefCard" data-retention></section></dialog><section class="prefCard" data-storage>
   <div class="storageHeading"><h3>Storage inventory</h3><div class="prefToolbar">
    <button type="button" data-open-retention aria-haspopup="dialog" aria-controls="retentionDrawer">Data retention</button>
    <button type="button" data-archive>Open archive</button>
    <button class="primary" type="button" data-scan>Scan all</button></div></div>
   <div data-scope role="group" aria-label="Storage categories">
    <button type="button" value="images" data-hint="Builds and layers"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4"/></svg><span>Docker images</span><small>Builds and layers</small></button>
    <button type="button" value="backups" data-hint="Backup files"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0 M4 6v12a8 3 0 0 0 16 0V6 M4 12a8 3 0 0 0 16 0"/></svg><span>Database backups</span><small>Backup files</small></button>
    <button type="button" value="wsl" data-hint="Backups and trials"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4"/></svg><span>WSL snapshots</span><small>Backups and trials</small></button>
    <button type="button" value="models" data-hint="Read-only"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10"/></svg><span>Ollama models</span><small>Read-only</small></button>
    <button type="button" value="sessions" data-hint="My account"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2"/></svg><span>Expired sign-ins</span><small>My account</small></button>
   </div>
   <div data-status role="status" tabindex="-1"></div>
   <div data-empty></div>
   <div data-inventory hidden>
    <div class="storageHeading"><div><h3 data-title></h3><p data-summary></p></div><div class="prefToolbar"><button type="button" data-measure>Measure unique layers</button><button type="button" data-refresh>Refresh</button></div></div>
    <div data-distribution hidden></div>
    <p data-notice></p>
    <label data-session hidden><input type="checkbox" data-include> Select this batch</label>
    <div data-tools class="prefToolbar">
     <input type="search" data-search aria-label="Search inventory" placeholder="Search by name, ID or status">
     <select data-filter aria-label="Filter by status"><option value="all">All statuses</option></select>
     <select data-sort aria-label="Sort inventory"><option value="size">Largest first</option><option value="date">Newest first</option><option value="name">Name A–Z</option></select>
     <button type="button" data-bulk>Select all eligible</button>
     <button type="button" data-bulk-overrides hidden>Select all admin overrides</button>
    </div>
    <table data-items></table>
    <div data-pager class="prefToolbar"><span data-range></span><button type="button" data-prev>Previous</button><button type="button" data-next>Next</button></div>
   </div>
   <div data-actions class="prefToolbar" hidden><strong data-selection aria-live="polite"></strong><button type="button" data-clear>Clear selection</button>
    <button type="button" class="primary" data-move>Move to Archive</button><button type="button" data-restore>Restore</button>
    <button type="button" class="danger" data-purge>Permanently delete</button></div>
   </section>`,
  users:()=>renderers.general()+'<div id="userAccessPanel" class="userAccessPanel"></div>'+ '<details class="settingsDetail"><summary>Local workspace accounts</summary>'+section('Local workspace accounts','<p class="muted">'+(session.require_login?'Sign-in is required.':'Local operator mode. Add an administrator before requiring sign-in.')+'</p>'+(users||[]).map(u=>'<p>'+esc(u.login)+' · '+esc(u.role)+' · '+(u.enabled?'Enabled':'Disabled')+(u.enabled?' <button data-disable="'+esc(u.login)+'">Disable</button>':'')+'</p>').join('')+
 '<label>Login<input id="loginName" autocomplete="off"></label><label>Role<select id="role"><option value="member">Member</option><option value="admin">Administrator</option></select></label><label>Password<input id="pw" type="password" autocomplete="new-password" minlength="12"></label>'+btn('user','Create or update user'))+'</details>',
  connections:()=>'<section class="connectionHealth prefCard" aria-label="Service checks"><h3>Service checks</h3>'+
   '<div class="healthFilters" role="group" aria-label="Filter by status">'+summary+'</div>'+
   '<div class="healthSearchBar"><input type="search" id="healthSearch" aria-label="Search services" placeholder="Search services">'+
   '<p id="healthResultCount" role="status"></p></div>'+
   '<div id="healthServiceGroups">'+serviceGroupsHtml+'</div><p id="healthEmpty" hidden></p>'+
   '<details class="settingsAdvanced settingsModelRecovery"><summary><span>Model recovery</span><small>Check, verify or restart the local model service</small></summary><div class="settingsAdvancedBody">'+modelLaneControls()+'</div></details>'+
   '<dialog id="serviceRecoveryPanel" class="wpDrawer" aria-labelledby="serviceRecoveryTitle">'+
   '<header class="wpEvidenceHeader"><div><h2 id="serviceRecoveryTitle"></h2><p id="serviceRecoveryStatus"></p></div>'+
   '<form method="dialog"><button autofocus>Close</button></form></header>'+
   '<p id="serviceRecoveryDetail"></p><h3>Recovery</h3><p id="serviceRecoveryNote"></p>'+
   '<details id="serviceRecoveryScript" hidden><summary>Host command</summary><pre id="serviceRecoveryCommand"></pre></details>'+
   '<button type="button" id="restartHealthService" hidden>Restart service</button>'+
   '<p id="serviceRecoveryFeedback" role="status"></p></dialog></section>',
 };
 const active=settingsPage().id;
 const checkedAt=appSettings?.refreshedAt;
 const timestamp=checkedAt?'Checked <time datetime="'+esc(checkedAt)+'">'+
  esc(new Date(checkedAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'medium'}))+'</time>':'No check time available.';
 const independent=['users','cleanup','connections'].includes(active);
 const content=settingsShell(active,true);
 content.innerHTML=
  '<p id="appSettingsSaveStatus" role="status"></p>'+
  '<fieldset id="runtimeFields" aria-label="Application settings"'+(!independent&&!appSettings?' disabled':'')+'>'+
  '<div id="settings-'+active+'">'+renderers[active]()+'</div></fieldset>';
 if(active==='connections')b.querySelector('.prefActions').innerHTML='<p>'+timestamp+'</p>';
 if(session.managed)b.querySelector('#settings-users>.settingsDetail')?.remove();
 if(active==='cleanup'){bindStorageReview(b.querySelector('[data-storage]'));bindRetention(b.querySelector('[data-retention]'));}
 if(active==='users'){
  void window.AutoPMAccess.render(el('userAccessPanel'));
  const local=b.querySelector('#settings-users>.settingsDetail');
  const identity=el('workspaceTitle').closest('.prefCard');
  const load=async()=>{
   identity.inert=true;
   if(local)local.inert=true;
   const notice=el('appSettingsRefreshStatus');
   notice.textContent='Loading workspace settings…';
   try{
    const data=await api('settings?cached=1');
    if(!identity.isConnected)return;
    applyAppSettings(data);
    const template=document.createElement('template');
    template.innerHTML=renderers.users();
    identity.replaceWith(template.content.querySelector('.prefCard'));
    if(local)local.replaceWith(template.content.querySelector('details'));
    bindIdentity();
    bindAccounts();
    notice.textContent='';
   }catch(error){
    if(identity.isConnected)notice.textContent='Refresh failed. '+error.message;
   }
  };
  void load();
 }
 if(active==='connections')void bindModelLane(b.querySelector('.modelLaneControl'))();
 const currentPanel=el('settings-'+active);
 currentPanel.querySelectorAll('.settingsRow').forEach((row,index)=>{
  const hint=row.querySelector('.settingsFieldHint');
  if(!hint)return;
  hint.id='pref-help-'+index;
  row.querySelectorAll('input,select').forEach(input=>input.setAttribute('aria-describedby',hint.id));
 });
 if(active!=='users')currentPanel.querySelector('.settingsSaveBar')?.prepend(el('appSettingsSaveStatus'));
 currentPanel.oninput=event=>{
  const saved=el('appSettingsSaveStatus');
  if(saved?.classList.contains('saveConfirmed')){saved.textContent='';saved.classList.remove('saveConfirmed');}
  if(event.target.matches('input[type=search], [data-scope], [data-items] input'))return;
  if(['profiles','services'].includes(active)||event.target.id==='workspaceTitle'||event.target.closest('#settings-users>.settingsDetail'))currentPanel.dataset.dirty='true';
 };
 const update=async body=>{
  if(currentPanel.inert)return;
  const form=active==='users'?currentPanel.querySelector(body.action?':scope>.settingsDetail':':scope>.prefCard'):currentPanel;
  const invalid=body.action==='disable'?null:form?.querySelector('input:invalid,select:invalid');
  if(invalid){
   for(let parent=invalid.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
   invalid.closest('dialog:not([open])')?.showModal();
   invalid.focus();invalid.reportValidity();return;
  }
  currentPanel.inert=true;
  const started=sequence;
  let saved=false;
  await work('Saving app settings…',async()=>{
   const result=await api('settings?cached=1',body);
   if(sequence!==started)return;
   applyAppSettings(result);
   if(!body.action){const updated=await api('session');if(sequence!==started)return;session=updated;}
   await route();saved=true;
  },{preserveFormOnError:true});
  currentPanel.inert=false;
  if(!saved&&sequence!==started)return;
  showSettingsSaveResult(saved);
 };
 function bindIdentity(){
  const title=el('workspaceTitle');
  window.AutoPMDesign.positionSave(title.closest('.prefCard'));
  const inconsistent=appSettings?.require_login===false||session.require_login===false;
  title.disabled=el('general').disabled=inconsistent;
  title.oninput=()=>title.setCustomValidity('');
  on('discardGeneral',()=>{title.value=appSettings.title??session.title;title.setCustomValidity('');currentPanel.removeAttribute('data-dirty');});
  on('general',()=>{
   if(inconsistent)return;
   title.setCustomValidity(title.value.trim()?'':'Enter a workspace name.');
   return update({title:title.value.trim(),require_login:true});
  });
 }
 function bindAccounts(){
  on('user',()=>update({action:'user',login:el('loginName').value,role:el('role').value,password:el('pw').value}));
  b.querySelectorAll('[data-disable]').forEach(n=>n.onclick=()=>{
   if(confirm('Disable '+n.dataset.disable+'?'))void update({action:'disable',login:n.dataset.disable});
  });
 }
 if(active==='users')bindAccounts();
 if(active==='services'){
 const inventory=el('modelInventory'),results=el('inventoryResults'),search=el('inventorySearch');
 const scan=el('reuseLocalModels'),status=el('reuseStatus');
 let artifacts=rt.localArtifacts||[],issues=[],busy=false;
 on('openInventory',()=>inventory.showModal());
 on('closeInventory',()=>inventory.close());
 on('inventoryDone',()=>{if(el('ollamaUrl').reportValidity())inventory.close();});
 const drawInventory=()=>{
  const query=search.value.trim().toLowerCase();
  const matches=name=>name.toLowerCase().includes(query);
  results.replaceChildren();
  search.hidden=!artifacts.length&&!issues.length&&!query;
  const add=(parent,tag,text)=>{
   const item=document.createElement(tag);item.textContent=text;parent.append(item);return item;
  };
  const registered=artifacts.filter(a=>matches(a.name));
  if(registered.length)add(results,'h4','Registered · '+registered.length);
  for(const artifact of registered){
   const row=add(results,'div','');row.className='inventoryItem';
   const name=add(row,'strong',artifact.name);
   add(name,'small','Revision '+artifact.id.slice(0,12));
   const remove=add(row,'button','Remove');
   remove.type='button';remove.disabled=busy;
   remove.setAttribute('aria-label','Remove registration for '+artifact.name);
   remove.onclick=async()=>{
    if(busy||!confirm('Remove '+artifact.name+' from Auto-PM? Ollama and shared weight files will remain installed.'))return;
    busy=scan.disabled=remove.disabled=true;
    try{
     await api('settings',{action:'removeLocalRegistration',name:artifact.name,revision:artifact.revision,confirmed:true});
     artifacts=artifacts.filter(a=>a!==artifact);
     status.textContent='Registration removed. Model files are unchanged.';
    }catch(error){status.textContent=error.message;}
    finally{busy=scan.disabled=false;drawInventory();}
   };
  }
  const groups=new Map();
  for(const issue of issues){
   const [name,...reason]=issue.split(' — ');
   if(!matches(name))continue;
   const message=reason.join(' — ')||'Check model files and read access.';
   if(!groups.has(message))groups.set(message,[]);
   groups.get(message).push(name);
  }
  for(const [reason,names] of groups){
   const group=add(results,'details','');
   const summary=add(group,'summary','');
   add(summary,'strong',reason.includes('text-only')?'Incompatible model type':reason.includes('read-only')?'Model store unavailable':'Needs attention');
   add(summary,'span',String(names.length));
   add(group,'p',reason);
   const list=add(group,'ul','');
   for(const name of names)add(list,'li',name);
   group.open=!!query||names.length<=3;
  }
  if(!results.childElementCount)add(results,'p',query?'No matching models.':'No models registered yet.');
 };
 search.oninput=drawInventory;
 drawInventory();
 on('reuseLocalModels',async()=>{
  if(busy)return;
  busy=scan.disabled=true;status.textContent='Checking installed models…';
  try{
   const result=await api('settings',{action:'reuseLocalModels'});
   issues=result.errors||[];search.value='';
   status.textContent=result.registered+' verified model'+(result.registered===1?'':'s')+' · '+issues.length+' skipped';
   try{
    const data=await api('settings?cached=1');
    artifacts=data.runtime?.localArtifacts||[];
   }catch{status.textContent+=' · Registration list unavailable. Refresh Settings to retry.';}
  }catch(error){status.textContent=error.message;}
  finally{busy=scan.disabled=false;drawInventory();}
 });
 const downloadButton=el('downloadLocalModel'),downloadTag=el('localModelTag');
 const downloadStatus=el('localModelDownloadStatus'),downloadProgress=el('localModelDownloadProgress');
 let downloadTimer;
 const displayDownload=download=>{
  if(!downloadButton.isConnected)return;
  const running=download?.state==='running';
  downloadButton.disabled=downloadTag.disabled=running;
  downloadProgress.hidden=!running;
  if(download?.progress==null)downloadProgress.removeAttribute('value');
  else downloadProgress.value=download.progress;
  downloadStatus.textContent=download?download.model+' · '+download.message:'';
  if(running)downloadTimer=setTimeout(checkDownload,1500);
 };
 async function checkDownload(){
  if(!downloadButton.isConnected)return;
  try{displayDownload((await api('settings?modelDownload=1')).download);}
  catch{displayDownload(null);downloadStatus.textContent='Download status unavailable. Reopen Models and services to check progress.';}
 }
 on('downloadLocalModel',async()=>{
  clearTimeout(downloadTimer);
  downloadButton.disabled=true;
  downloadStatus.textContent='Requesting download…';
  try{displayDownload((await api('settings',{action:'downloadLocalModel',model:downloadTag.value})).download);}
  catch(error){downloadButton.disabled=false;downloadStatus.textContent=error.message;}
 });
 void checkDownload();
 const runtimeBody=()=>({inferenceRuntime:el('inferenceRuntime').value,chatModel:el('chatModel').value,chatKeyId:el('chatKeyId').value||null,embedModel:el('embedModel').value,ollamaUrl:el('ollamaUrl').value,n8nUrl:el('n8nUrl').value,runnerUrl:el('runnerUrl').value,runnerToken:el('runnerToken').value,ddgsUrl:el('ddgsUrl').value,degoogUrl:el('degoogUrl').value,degoogApiKey:el('degoogApiKey').value});
 const chatProvider=el('chatKeyId');chatProvider.disabled=true;
 on('discardServices',renderAppSettings);
 currentPanel.querySelector('[data-key-handoff]').onclick=event=>{
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
  modelHandoff={user:session.login,values:runtimeBody(),dirty:currentPanel.hasAttribute('data-dirty'),scroll:document.scrollingElement.scrollTop};
  currentPanel.removeAttribute('data-dirty');
 };
 const returning=modelHandoff?.user===session.login?modelHandoff:null;
 if(returning){
  for(const [id,value] of Object.entries(returning.values))if(id!=='chatKeyId')el(id).value=value;
  if(returning.dirty)currentPanel.dataset.dirty='true';
  modelHandoff=null;
 }
 const selectedKey=returning?returning.values.chatKeyId:rt.chatKeyId;
 if(selectedKey)chatProvider.innerHTML+='<option selected value="'+esc(selectedKey)+'">Saved API key (loading…)</option>';
 const loadCredentials=()=>api('settings/apikeys').then(data=>{
  if(!chatProvider.isConnected)return;
  const keys=data.keys.filter(key=>key.configured!==false);
  chatProvider.innerHTML='<option value="">Local Models</option>'+keys.map(key=>'<option value="'+esc(key.id)+'">'+esc(key.label)+' — '+esc(key.base_url)+'</option>').join('');
  if(selectedKey&&!keys.some(key=>key.id===selectedKey))chatProvider.innerHTML+='<option value="'+esc(selectedKey)+'">Key missing — select another key</option>';
  chatProvider.value=selectedKey||'';chatProvider.disabled=false;
  el('chatProviderStatus').textContent='';
  if(returning){chatProvider.focus();document.scrollingElement.scrollTop=returning.scroll;}
 }).catch(error=>{if(chatProvider.isConnected){
   const retry=document.createElement('button');
   retry.textContent='Retry credentials';retry.onclick=loadCredentials;
   el('chatProviderStatus').replaceChildren('API keys could not be loaded. ',retry);
  }});
 void loadCredentials();
 on('systemChatPrompts',()=>window.projectPrompts?.openSystem('assistant'));
 on('runtime',()=>update({action:'runtime',runtime:runtimeBody()}));
 }
 if(active==='profiles'){
 const profileContainer=el('systemExec-profile-panel')?.parentElement;
 if(profileContainer){const backend=document.createElement('details');backend.className='profileBackendControls prefCard';backend.open=true;backend.innerHTML='<summary>Global parallelism and quick test</summary>';for(const control of [...profileContainer.children])if(control.classList.contains('settingsRow')||control.classList.contains('settingsInlineAction'))backend.append(control);profileContainer.querySelector('.settingsSaveBar').before(backend);}
 globalThis.executionProfileUI?.bind('systemExec-',rt.executionSettings,{maxResearchCalls:rt.maxResearchCalls,researchCacheTtlDays:rt.researchCacheTtlDays},false);
 on('discardProfile',renderAppSettings);
 on('fastUatSystem',()=>{applyFastUatSettings('systemExec-');el('settings-profiles').dataset.dirty='true';});
 on('saveExecutionSettings',()=>update({action:'runtime',runtime:{modelParallelism:Number(el('modelParallelism').value),executionSettings:collectExecutionSettings('systemExec-')}}));
 }
 if(active==='profiles'){
  const card=el('systemExec-profile-panel');
  const bar=currentPanel.querySelector('.settingsSaveBar');
  bar.prepend(card.querySelector('header h3'));
  card.prepend(bar);
 }
 if(['services','profiles'].includes(active))window.AutoPMDesign.positionSave(currentPanel);
 if(active!=='connections')return;
 const healthSearch=el('healthSearch'),healthFilters=[...b.querySelectorAll('[data-health-filter]')];
 const healthGroups=[...b.querySelectorAll('[data-health-group]')];
 let healthFilter='All services';
 function filterServices(){
  const query=healthSearch.value.trim().toLowerCase();
  let count=0;
  for(const group of healthGroups){
   let visible=false;
   for(const row of group.querySelectorAll('[data-health-service]')){
    const name=row.dataset.healthService;
    row.hidden=(healthFilter!=='All services'&&serviceStatus(services[name])!==healthFilter)||
     !serviceLabel(name).toLowerCase().includes(query);
    if(!row.hidden){count++;visible=true;}
   }
   group.hidden=!visible;
  }
  const empty=el('healthEmpty');
  empty.hidden=count!==0;
  empty.textContent=inventory.length?'No services match these filters.':'Refresh settings to check service status.';
  el('healthResultCount').textContent=inventory.length?count+' of '+inventory.length+' services':'';
 }
 healthSearch.oninput=filterServices;
 for(const button of healthFilters)button.onclick=()=>{
  healthFilter=button.dataset.healthFilter;
  for(const filter of healthFilters)filter.setAttribute('aria-pressed',String(filter===button));
  filterServices();
 };
 filterServices();
 const recoveryPanel=el('serviceRecoveryPanel'),restartService=el('restartHealthService');
 const recoveryFeedback=el('serviceRecoveryFeedback');
 let selectedService,restarting=false;
 b.querySelectorAll('[data-service-recovery]').forEach(button=>button.onclick=()=>{
  const name=button.dataset.serviceRecovery,item=services[name],state=serviceStatus(item);
  selectedService=name;
  el('serviceRecoveryTitle').textContent=serviceLabel(name);
  const status=el('serviceRecoveryStatus');
  status.className='serviceState';
  status.dataset.state=state;
  status.textContent=state+(item.ms==null?'':' · '+item.ms+' ms');
  const detail=el('serviceRecoveryDetail');
  detail.textContent=[item.error,item.detail||(item.status?'HTTP '+item.status:'')].filter(Boolean).join(' · ');
  detail.hidden=!detail.textContent;
  el('serviceRecoveryNote').textContent=item.recovery||
   (item.command?'Run on the host that manages this service.':'Restart this service through its host supervisor.');
  el('serviceRecoveryCommand').textContent=item.command||'';
  el('serviceRecoveryScript').hidden=!item.command;
  restartService.hidden=!(live.restartable||[]).includes(name);
  if(!restartService.hidden)el('serviceRecoveryNote').textContent+=' Restarting can interrupt active requests.';
  restartService.disabled=restarting;
  recoveryFeedback.textContent='';
  recoveryPanel.showModal();
 });
 restartService.onclick=async()=>{
  const name=selectedService;
  if(restarting)return;
  if(!window.confirm('Restart '+serviceLabel(name)+'? Active requests to this service may be interrupted.'))return;
  restarting=restartService.disabled=true;
  recoveryFeedback.textContent='Restarting '+serviceLabel(name)+'…';
  try{
   await api('settings',{action:'restart',service:name});
   recoveryPanel.close();
   await refreshAppSettings({loadCached:false});
  }catch(error){
   recoveryFeedback.textContent=name==='workspace'?'Connection interrupted. Refresh after Workspace finishes restarting.':error.message;
  }finally{restarting=restartService.disabled=false;}
 };
}
let checkedToolSetup = false;
window.addEventListener('autopm-session-changed', () => { checkedToolSetup = false; });
window.addEventListener('autopm-session-changed',()=>{
 sessionRetryWatch?.stop();sessionRetryWatch=null;
 retryWatch?.stop();retryWatch=null;
});
let routeReads;
async function route({savedPlanningSetup, skipOwnerCheck = false, loginNotice = ''}={}){
 document.querySelector('[data-feature-changes]')?.remove();
 routeReads?.abort();
 routeReads=new AbortController();
 const {signal}=routeReads;
 const read=path=>api(path,undefined,signal);
 window.AutoPMToolSetup?.dispose();
 if(location.pathname==='/integrations'){
  const legacy=new URLSearchParams(location.search);
  const target=[legacy.get('service')||'docs',legacy.get('guided')].filter(Boolean).map(encodeURIComponent);
  history.replaceState(history.state,'','/'+(location.hash||'#settings/integrations/'+target.join('/')));
 }
 const seq=++sequence;
 const [kind,arg,sub]=location.hash.slice(1).split('/');
 if(screen==='Live Execution'&&!(arg===current?.id&&['execution','live-execution'].includes(sub)))window.disposeLiveExecutionDesk?.();
 if(!(kind==='settings'&&['apikeys','services'].includes(arg)))modelHandoff=null;
 if(kind==='settings'&&arg==='tool-setup'){location.replace('#settings/integrations');return;}
 const setupRoute=kind==='onboarding';
 const settingsRoute=kind==='settings';
 const existingSession=Boolean(session);
 closeDashboardStream();
 if(!settingsRoute&&!busy&&!el('dashboardActivity'))showProgress('Loading workspace.');
 try{
  if(!session||session.nativeAuthentication!==true&&!settingsRoute)session=await api('session');
  if(seq!==sequence)return;
  refreshResearch?.();
  el('logout').hidden=!session.login;
  window.autoPmTimeoutValues=session.timeouts||{};
  if(session.allowed&&session.managed&&!sessionRetryWatch)sessionRetryWatch=watchRetryPath('session/model-retries');
  const setup = window.AutoPMToolSetup;
  const shell = title => {
   current=null;screen=title;renderProjectStop();sidebar();
   el('title').textContent=title;el('crumb').textContent='Workspace';
   el('sections').replaceChildren();el('status').textContent='';
  };
  const signedIn = async () => {
   session=null;
   window.dispatchEvent(new Event('autopm-session-changed'));
   await route();
  };
  let firstOwnerRequired = false;
  if(setup&&!session.login&&!skipOwnerCheck){
   const result=await api('setup/status').catch(error=>{
    if(error.status===404) return null;
    throw error;
   });
   if(seq!==sequence)return;
   firstOwnerRequired=result?.firstOwnerRequired===true;
  }
  if(firstOwnerRequired){
   list=[];shell('Create your Auto-PM account');
   setup.owner(el('body'),api,signedIn,message=>{
    if(seq===sequence)void route({skipOwnerCheck:true,loginNotice:message});
   });
   return;
  }
  if(!session.allowed||loginNotice){
   list=[];shell('Sign in');
   el('body').innerHTML=section('Workspace access','<form id="signInForm"><label>Login<input required id="loginName" autocomplete="username"></label><label>Password<input required id="pw" type="password" autocomplete="current-password"></label><button id="login" type="submit" class="primary">Sign in</button></form>');
   el('status').textContent=loginNotice;
   el('signInForm').onsubmit=event=>{
    event.preventDefault();
    return work('Signing in…',async()=>{
    const password=el('pw');
    try{await api('login',{login:el('loginName').value,password:password.value});}
    finally{password.value='';}
    await signedIn();
   });
   };
   return;
  }
  const launch=location.hash.match(/^#feature\/([a-f0-9-]{36})\/prototype\/([a-f0-9]{64})$/);
  if(launch){
   location.replace('#feature/'+launch[1]+'/documentation');
   return;
  }
  if(setup&&(setupRoute||session.login&&!checkedToolSetup)){
   const resource=await api('tool-setup').catch(error=>{
    if(kind==='onboarding'||error.status===401)throw error;
    // An unavailable optional setup service must not block signed-in users.
    return null;
   });
   if(seq!==sequence)return;
   if(session.login)checkedToolSetup=true;
   if(resource?.onboarding?.status==='skipped')setup.showSettling(el('body'),resource.jobs);
   if(resource?.onboarding?.status==='needed'&&resource.canManage&&!setupRoute&&!settingsRoute){
    location.hash='#onboarding';return;
   }
   if(setupRoute){
    if(kind==='onboarding'&&resource?.onboarding?.status!=='needed'){location.hash='#projects';return;}
    if(!resource?.onboarding){
     shell('Application settings');
     const panel=el('body');
     panel.innerHTML='<h2>Tool setup</h2><p role="status">Tool information is unavailable.</p><button>Retry</button>';
     panel.querySelector('button').onclick=route;
     return;
    }
    shell(kind==='onboarding'?'Set up your tools':'Application settings');
    setup.mount(el('body'),{api,initial:resource,onboarding:true,user:session.login});
    return;
   }
  }
  if(kind==='knowledge-index'){location.replace('#settings/knowledge');return;}
  if(kind==='reports'){
   current=null;screen='Reports';sidebar();el('title').textContent='Reports';el('crumb').textContent='Auto-PM';el('sections').innerHTML='';el('status').textContent='';
   const host=document.createElement('div');
   el('body').replaceChildren(host);
   await window.AutoPMReports.overview(host,api,arg,sub);
   return;
  }
  if(kind==='enterprise-search'){current=null;screen='Enterprise Search';sidebar();el('title').textContent=screen;el('crumb').textContent='Auto-PM';el('sections').innerHTML='';el('status').textContent='';await window.AutoPMIntelligence.render({host:el('body'),admin:false});return;}
  if(settingsRoute){
   current=null;
   screen='App settings';
   if(!busy)showProgress('');
   sidebar();el('crumb').textContent='Auto-PM';el('title').textContent='Application settings';
   el('sections').replaceChildren();
   const page=settingsPage();
   if(!page?.visible(session)){
    el('body').textContent='This settings page is unavailable for your account.';
    return;
   }

   if(['runtime','storage','users'].includes(page.renderer)){
    render();
    // Lock staged fields before the first paint so a cached read cannot replace new input.
    if(page.renderer==='runtime'&&seq===sequence&&!el('settings-services')?.hasAttribute('data-dirty'))void refreshAppSettings({loadCached:true});
   }else void renderIndependentSettings(page,sub);
   if(!existingSession)void api('features').then(rows=>{
    if(seq!==sequence)return;
    list=rows;
    sidebar();
   }).catch(()=>{});
   return;
  }
  if(!kind||kind==='new'||kind==='projects'){
   current=null;screen='Projects';renderProjectStop();sidebar();
   el('sections').replaceChildren();el('body').replaceChildren();el('crumb').textContent='Workspace';
   await hierarchyPage(arg,seq,sub);return;
  }
  let id=arg;
  if(/^[a-f0-9-]{36}$/.test(kind))id=kind;
  if(!/^[a-f0-9-]{36}$/.test(id||''))id=null;
  if(seq!==sequence)return;
  if(!id){location.hash='#projects';return;}
  if(current?.id!==id){
   window.disposeLiveExecutionDesk?.();
   el('body').replaceChildren();
   el('title').textContent='Opening feature…';
   el('crumb').textContent='Workspace';
   el('sections').replaceChildren();
   el('stopProjectExecution').hidden=true;
  }
  const [rows,p]=await Promise.all([
   session.nativeAuthentication&&id===current?.id?list:read('features'),
   read('features/'+id),
  ]);
  if(seq!==sequence)return;
  if(!p){location.hash='#projects';return;}
  if(p&&sub==='model-context'){location.hash='#feature/'+p.id+'/work-packages/tracker';return;}
  if(p&&savedPlanningSetup?.projectId===p.id&&savedPlanningSetup.result.destination.id===p.planningDestination)
   p.savedPlanningSetup=savedPlanningSetup.result;
  const legacyResearch=sub==='research'||sub==='assumptions';
  const legacyProjectChat=['project-chat','project-intelligence'].includes(sub);
  const view=legacyProjectChat?'chat':legacyResearch||sub==='dashboards'?'documentation':sub;
  if(p&&legacyProjectChat)history.replaceState(null,'',dest(p,'Chat'));
  const landing=p.state==='documentation'&&view==='chat'&&location.hash.split('/')[3]!=='conversation';
  if(landing)history.replaceState(null,'',dest(p,'Documentation'));
  const next=projectScreen(p,landing?'documentation':view,kind);
  if(p?.projectId&&sub==='settings'&&location.hash.split('/')[3]==='openproject')renderProjectSettings.active={projectId:p.id,id:'integrations'};
  if(p&&sub==='credentials'){renderProjectSettings.active={projectId:p.id,id:'integrations'};history.replaceState(null,'',dest(p,'Settings'));}
  if(p&&sub==='foundation'&&next==='Work Packages'){
   planningSession(p,'tab',0);
   if(!location.hash.slice(1).split('/')[3])history.replaceState(null,'',dest(p,'Work Packages'));
  }
  if(p&&sub==='work-packages'&&next==='Work Packages'){const linkedTab=({planning:1,tracker:2,questions:2,advanced:3})[location.hash.slice(1).split('/')[3]];if(Number.isInteger(linkedTab))planningSession(p,'tab',linkedTab);}
  const base=p?'features/'+p.id+'/':'';
  const data=next==='Work Packages'?await read(base+'snapshots'):next==='Activity Log'?await read(base+'activity'):null;
  if(seq!==sequence)return;
  if(legacyResearch&&next==='Documentation')history.replaceState(null,'',dest(p,'Documentation')+'/research');
  if(next==='Work Packages'&&data?.planningReview)p.savedPlanningReview=data.planningReview;current=p;screen=next;list=rows;
  if(next==='Documentation')dashboardUpdate=dashboardSnapshot(p);
  if(next==='Work Packages')snapshot=data;if(next==='Activity Log')activity=data;
  render();
  if(next==='Documentation'){
   let operation=dashboardUpdate.operation;
   const checkEvents=new Map([
    ['Checked documentation impact',p.documentationRefreshChecks?.documents?.eventId],
    ['Checked workflow diagrams',p.documentationRefreshChecks?.workflows?.eventId],
   ]);
   startDashboardStream(p,async snapshot=>{
    const finished=operation&&!snapshot.operation;
    operation=snapshot.operation;
    const checkCompleted=[...checkEvents].some(([action,id])=>{
     const event=snapshot.events.find(entry=>entry.action===action);
     return event&&String(event.id)!==String(id);
    });
    if(!operation&&!busy&&(finished||checkCompleted)){
     const wasOpen=el('refreshScopeDrawer')?.open;
     await route();
     if(wasOpen&&current?.id===p.id&&screen==='Documentation')el('refreshScopeDrawer')?.showModal();
     return;
    }
    renderDashboardActivity();
   });
  }
 }catch(e){if(seq!==sequence)return;el('title').textContent='Unable to open section';el('sections').innerHTML='';el('body').innerHTML=btn('retry','Retry');el('status').textContent=e.message;on('retry',route)}
 finally{if(seq===sequence&&!busy&&el('status').querySelector('.progressSpinner'))el('status').textContent=''}
}
on('logout',()=>work('Signing out…',async()=>{await api('logout',{});guidanceDrafts.clear();projectConversations.clear();session=null;window.dispatchEvent(new Event('autopm-session-changed'));el('toolSetupSettling')?.remove();el('modelLaneAlert')?.remove();applyAppSettings(null);await route()}));
const refreshResearch=window.installContextResearch?.({api,scope:()=>{
 const [kind,id]=location.hash.slice(1).split('/');
 if(!session?.allowed||!/^[-a-f0-9]{36}$/i.test(id||''))return;
 if(kind==='projects')return {base:'projects/'+id+'/research',id};
 if(kind==='feature'||kind==='project'||kind==='reports')return {base:'features/'+id+'/research',id};
},notify:message=>{if(el('status'))el('status').textContent=message;}});
function dirtySettings(){
 const dialog=document.querySelector('dialog[open][id=keyDrawer],dialog[open][id=connectionDrawer]');
 if(dialog?.leaveGuard){
  dialog.leaveGuard.sync();
  if(dialog.hasAttribute('data-saving')||dialog.leaveGuard.dirty())return dialog;
 }
 return document.querySelector('.settingsWorkspace [data-dirty],.scopedManager [data-dirty]');
}
window.navigation?.addEventListener('navigate',event=>{
 if(!event.hashChange||!event.cancelable)return;
 const draft=dirtySettings();
 if(!draft&&modelHandoff?.dirty&&!/^#settings\/(services|apikeys)$/.test(new URL(event.destination.url).hash)){
  if(!confirm('Discard unsaved model and service changes?'))event.preventDefault();
  else modelHandoff=null;
 }
 if(!draft)return;
 if(draft.leaveGuard){
  event.preventDefault();
  draft.leaveGuard.decide(()=>{draft.leaveGuard.close();location.assign(event.destination.url);});
  return;
 }
 if(!confirm(draft.matches('[data-enterprise-guidance]')?'Leave this page? Your guidance draft stays in this tab.':'Discard unsaved settings changes?')){
  event.preventDefault();return;
 }
 draft.removeAttribute('data-dirty');
});
window.addEventListener('beforeunload',event=>{
 if(dirtySettings()||modelHandoff?.dirty){event.preventDefault();event.returnValue='';}
});
window.addEventListener('hashchange',event=>{
 const draft=dirtySettings();
 if(draft&&!confirm(draft.matches('[data-enterprise-guidance]')?'Leave this page? Your guidance draft stays in this tab.':'Discard unsaved settings changes?')){
  history.replaceState(history.state,'',event.oldURL);
  return;
 }
 if(draft)draft.removeAttribute('data-dirty');
 void route();
});route().finally(()=>refreshResearch?.());

const chatDrafts=new Map();
let pendingChat=null;
let outlineWidth=40;
function addOutlineDivider(panel){
 addPanelDivider(panel,'outlineDivider','Resize outline and chat',25,60,outlineWidth,width=>{
  outlineWidth=width;
  panel.parentElement.style.setProperty('--outline-share',width/100);
 });
}
function addPanelDivider(panel,className,label,min,max,width,onResize){
 const layout=panel.parentElement;
 const divider=document.createElement('div');
 divider.className=className;
 divider.tabIndex=0;
 divider.setAttribute('role','separator');
 divider.setAttribute('aria-label',label);
 divider.setAttribute('aria-orientation','vertical');
 divider.setAttribute('aria-controls',panel.id);
 divider.setAttribute('aria-valuemin',min);
 divider.setAttribute('aria-valuemax',max);
 function resize(nextWidth){
  width=Math.min(max,Math.max(min,Math.round(nextWidth)));
  onResize(width);
  divider.setAttribute('aria-valuenow',width);
 }
 resize(width);
 panel.after(divider);
 let grabOffset=0;
 divider.onpointerdown=event=>{
  if(!event.isPrimary||event.button!==0)return;
  grabOffset=event.clientX-divider.getBoundingClientRect().left;
  divider.setPointerCapture(event.pointerId);
 };
 divider.onpointermove=event=>{
  if(!divider.hasPointerCapture(event.pointerId))return;
  const {left,width}=layout.getBoundingClientRect();
  resize(100*(event.clientX-left-grabOffset)/(width-divider.offsetWidth));
 };
 divider.onkeydown=event=>{
  const widths={ArrowLeft:width-2,ArrowRight:width+2,Home:min,End:max};
  if(!Object.hasOwn(widths,event.key))return;
  event.preventDefault();
  resize(widths[event.key]);
 };
}
function researchPanel(box,c,start,featureId){
 const panel=document.createElement('section'),bar=box.closest('.chatBar');
 bar.style.display='block';bar.prepend(panel);
 panel.className='chatResearchPanel';
 const toggle=document.createElement('button');
 toggle.type='button';
 toggle.className='deepResearchToggle';
 toggle.setAttribute('role','switch');
 toggle.setAttribute('aria-label','Deep Research');
 toggle.innerHTML='<span>Deep Research</span><i aria-hidden="true"></i>';
 box.after(toggle);
 panel.innerHTML='<div hidden><label>Provider <select><option value="local">Local model / DDGS and DeGoog</option></select></label>'+
 '<p>Only the reviewed public query goes to search or Gemini. Search services may forward it upstream. Official pages may be fetched. Gemini stores background interactions and can exceed the reservation.</p>'+
 '<input maxlength="400" placeholder="Optional research instructions" aria-label="Research instructions"></div>';
 const provider=panel.querySelector('select'),options=panel.firstElementChild;
 let config={},connections=[],changed=false,deep=false;
 function setDeep(enabled){
  deep=enabled;
  toggle.setAttribute('aria-checked',String(deep));
  toggle.title='Deep Research '+(deep?'on':'off');
  options.hidden=!deep;
  panel.hidden=!deep&&!c.investigations?.length;
 }
 setDeep(false);
 toggle.onclick=()=>{changed=true;setDeep(!deep);};
 const endpoint='features/'+featureId+'/integrations';
 const ready=featureId?Promise.all([api(endpoint),api(endpoint+'?operation=researchSettings')]).then(([list,settings])=>{
  config=settings;connections=list.connections.filter(row=>row.status==='verified');
  provider.replaceChildren();
  if(config.available.split(',').includes('local'))provider.add(new Option('Local model / DDGS and DeGoog','local'));
  for(const row of connections.filter(row=>config.available.split(',').includes(row.providerId)))
   provider.add(new Option(row.label+' / '+row.providerId,row.connectionId));
  const selected=config.provider==='local'?'local':connections.find(row=>row.providerId===config.provider)?.connectionId;
  provider.value=selected||'';
  if(!changed)setDeep(config.mode==='deep');
 }).catch(()=>{provider.disabled=true;}):Promise.resolve();
 for(const run of [...(c.investigations||[])].reverse()){
  const item=document.createElement('details');
  panel.append(item);item.open=run===c.investigations.at(-1);
  const index=run.steps.length,last=run.reports?.at(-1);
  const ids=new Set(run.steps.flatMap(step=>step.ids));
  const retired=last?.mapping&&Object.values(last.mapping).some(id=>{
   const row=c.researchJournal?.evidence?.find(r=>r.evidence_id===id);
   return !row||row.retired||row.superseded_by;
  });
  if(retired){item.open=true;item.textContent=run.objective+' / Evidence retired. Start a new investigation.';continue;}
  const sources=((run.journal||c.researchJournal)?.evidence||[]).filter(row=>ids.has(row.evidence_id)&&!row.retired&&!row.superseded_by&&/^https?:\/\//i.test(row.url));
  const reserved=run.steps.reduce((n,s)=>n+(s.mills||0),0);
  item.innerHTML='<summary>'+esc(run.objective)+' / '+(run.mode==='deep'?'Deep Research':'Web Search')+' / '+esc(run.status)+' / '+index+' of '+run.queries.length+'</summary>'+
   '<p>'+esc(run.provider||'local')+' / '+(run.instructions?esc(run.instructions)+' / ':'')+esc(run.context)+' / '+run.matches+' retained matches / '+Math.round((run.elapsed||0)/1000)+'s</p>'+
   '<p>Estimated $'+((run.estimate||0)/1000).toFixed(3)+' / Reserved $'+(reserved/1000).toFixed(3)+' / Actual billing unavailable</p>'+
   (run.gap?'<p>Local coverage gap: '+esc(run.gap)+'</p>':'')+
   '<ol>'+run.queries.map((q,i)=>'<li>'+esc(run.steps[i]?.query||q)+(i<index?' (attempted)':'')+'</li>').join('')+'</ol>'+
   run.steps.map(step=>'<p>'+esc(step.ids.every(id=>sources.some(s=>s.evidence_id===id))?step.notes:'Evidence no longer available')+'</p><small>'+
    esc([step.error,...step.unavailable||[],step.credits!=null?step.credits+' credits':'',step.usage?JSON.stringify(step.usage):''].filter(Boolean).join(', '))+'</small>').join('')+
   sources.map(row=>'<p><a target="_blank" rel="noopener noreferrer" href="'+esc(row.url)+'">'+esc(row.evidence_id+' / '+row.title)+'</a></p>').join('');
  for(const revision of run.reports||[]){
   const block=document.createElement('details');block.open=revision===last;
   block.innerHTML='<summary>Report '+revision.revision+(revision.approved?' / Approved':'')+'</summary>';
   const body=document.createElement('article');
   for(const line of revision.text.split('\n\n')){
    const el=document.createElement(['Executive summary','Key findings','Supporting evidence','Alternatives and comparisons','Conflicting information','Risks and limitations','Recommendations','Outstanding questions','Bibliography'].includes(line)?'h3':'p');
    for(const token of line.split(/(EV-\d+)/)){
     const row=sources.find(s=>s.evidence_id===token);
     if(row){const link=document.createElement('a');link.href=row.url;link.rel='noopener noreferrer';link.target='_blank';link.textContent=token;el.append(link);}
     else el.append(token);
    }
    body.append(el);
   }
   block.append(body);item.append(block);
  }
  const button=(label,fn)=>{
   const b=document.createElement('button');b.type='button';b.style.margin='6px 6px 0 0';b.textContent=label;b.onclick=fn;item.append(b);
  };
  const send=(action,extra={})=>start({action,id:run.id,...extra});
  if(run.status==='review'){
   const question=document.createElement('p');question.textContent=run.clarification||'Review the public query.';item.append(question);
   const query=document.createElement('input');query.value=run.queries[index]||run.objective;query.maxLength=240;query.setAttribute('aria-label','Public query');item.append(query);
   const notes=document.createElement('input');notes.value=run.instructions||'';notes.maxLength=400;notes.placeholder='Clarification or local instructions';item.append(notes);
   button('Save plan edits',()=>send('edit',{query:query.value,instructions:notes.value}));
   button('Send public query',async()=>{
    const progress=document.createElement('p');
    progress.setAttribute('role','status');
    progress.textContent=run.provider==='research.gemini'?'Submitting managed investigation...':'Searching and reviewing evidence...';
    if(run.provider!=='research.gemini'){
     const cancel=document.createElement('button');cancel.type='button';cancel.dataset.projectStop='';cancel.textContent='Cancel active round';
     cancel.onclick=async()=>{
      try{
       const result=await api('features/'+featureId+'/ask',{research:{action:'interrupt',id:run.id}});
       progress.textContent=result.requested?'Cancellation requested.':'Round no longer active here. Check saved progress.';
      }catch{progress.textContent='Could not confirm cancellation.';}
     };
     progress.append(cancel);
    }
    item.append(progress);
    try{await send('next',{index,query:query.value,instructions:notes.value});}finally{progress.remove();}
   });
   button('Stop',()=>send('stop'));
   const repair=document.createElement('details');repair.innerHTML='<summary>Recovery</summary>';
   button('Reconcile interrupted reservation',()=>send('recover'));repair.append(item.lastElementChild);item.append(repair);
  }
  if(run.status==='paused'||run.status==='interrupted'&&index<run.limit)button('Resume',()=>send('resume'));
  if(['pending','submitting'].includes(run.status))button('Check progress',()=>send('poll'));
  if(['review','paused','pending','interrupted'].includes(run.status))button('Cancel',()=>send('cancel'));
  if(index&&['review','paused','interrupted','failed'].includes(run.status))button('Finish with available evidence',()=>send('finish'));
  if(['uncertain','submitting'].includes(run.status))item.append(' Submission unconfirmed. Check provider records before starting another investigation.');
  if(last?.ids.length&&run.status==='complete'&&!last.approved){
   const decision=document.createElement('input');decision.placeholder='Decision on conflicting claims';if(last.conflict)item.append(decision);
   button('Approve for planning',()=>send('approve',{decision:decision.value}));
  }
  if(run.origin){item.append(' Open Deep Research for publication and reviewed changes.');continue;}
  if(last?.approved){
   if(last.decision)item.append(' Decision: '+last.decision+' ');
   item.append(' Approved evidence available for requirements and planning. ');
   for(const scope of ['feature','project'])button('Save to '+scope+' knowledge',()=>work('Saving research',async()=>{
    await ready;
    await api('folder-rag/source-add',{projectId:scope==='project'?config.projectId:featureId,scope,featureId,
     investigation:run.id,revision:last.revision});
    item.append(' Saved to '+scope+'. ');
   }));
   if(last.publication)item.append('Outline '+last.publication.state+' ');
   void ready.then(()=>{
    for(const row of connections.filter(c=>c.providerId==='docs.outline'))
     button('Publish to '+row.label,()=>send('publish',{connectionId:row.connectionId}));
   });
  }
  if(['complete','cancelled','failed'].includes(run.status)){
   const again={action:'plan',parent:run.id,objective:run.objective,instructions:run.instructions,mode:run.mode};
   button(run.status==='failed'||run.steps.some(s=>s.error)?'Retry as new research':'Research again',()=>start({...again,provider:run.provider,connectionId:run.connectionId}));
   void ready.then(()=>{if(run.provider!=='local'&&config.fallback==='offer-local')button('Start local follow-up',()=>start({...again,provider:'local'}));});
  }
 }
 return ()=>deep&&{action:'plan',mode:'deep',objective:box.value,instructions:panel.querySelector('div input').value,
  provider:connections.find(r=>r.connectionId===provider.value)?.providerId||provider.value||'unavailable',connectionId:provider.value};
}


function chatComposerMarkup(){return '<div class="chatBar"><div id="chips"></div><div class="composeRow"><input hidden type="file" id="files" accept=".txt,.md,.csv,.json,.log" multiple><button id="attach" aria-label="Attach text files" title="Attach text files">'+icon('<path d="M12 5v14M5 12h14"/>')+'</button><textarea id="message" rows="1" aria-label="Message project assistant" placeholder="Message this feature…"></textarea><button disabled data-unavailable aria-label="Voice recording unavailable" title="Voice recording unavailable">'+icon('<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/>')+'</button><button id="chatSettings" aria-label="Feature settings" title="Feature settings">'+icon('<path d="M4 6h7m4 0h5M4 12h2m4 0h10M4 18h9m4 0h3"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="15" cy="18" r="2"/>')+'</button><button class="sendChat" id="send" aria-label="Send message" title="Send message">'+icon('<path d="M12 19V5m-6 6 6-6 6 6"/>')+'</button></div></div><dialog id="historyDialog"><div class="historyHead"><h2>Conversation History</h2><button id="closeHistory">Close</button></div><div id="historyList"></div></dialog>';}
function renderChat(p,body){
 const intake=!p||isIntake(p),key=p?.id||'new',c=p?.content||{},turns=(intake?c.history:c.questions)||[],locked=Boolean(c.documentation||(p&&!isIntake(p)));
 const previousOutline=body.querySelector('#proposedOutline');
 const outlineOpen=previousOutline?.dataset.project===key?previousOutline.open:true;
 const stagedResearch=c.outlineResearch?.pending?c.outlineResearch:null;
 const research=p?.state==='creating'&&c.pageResearch?.pendingOwner?c.pageResearch:null;
 const pending=pendingChat?.key===key?pendingChat:null;
 const showPendingTurn=pending&&turns.length===pending.index;
 if(turns.length&&chatDrafts.get(key)?.startProject)chatDrafts.delete(key);
 const draft=chatDrafts.get(key)||{text:'',files:[]};chatDrafts.set(key,draft);
 const transcript=msgs=>msgs.map(m=>{
  // Hide the question list appended to older intake replies.
  const turn=intake&&c.draft&&m.role==='assistant'
   ?{...m,content:m.content.replace(/\n\n### Open questions\n- [\s\S]+$/,'')}
   :m;
  return chatTurn(turn);
 }).join('');
 body.innerHTML='<div class="projectChat"><div class="chatActions" role="group" aria-label="Conversation controls">'+(intake&&c.draft&&!research&&!stagedResearch&&!locked?(c.finalized?btn('setup','Create Documentation',true):btn('setup',c.outlineResearch?'Continue outline research':'Research and finalize outline',true)):(c.documentation||(p&&!isIntake(p))?btn('openProject','Open project documentation',true):''))+'<button id="historyChat">Conversation History</button><button id="resetChat">Reset Chat</button></div><div id="transcript" tabindex="0" aria-label="Project messages">'+(turns.length?transcript(turns):pending?'':'<div class="blankChat">What would you like to know about this feature?</div>')+'</div>'+chatComposerMarkup()+'</div>';
 on('openProject',()=>{location.hash=dest(p,'Documentation')});
 on('chatSettings',()=>{
  if(!intake){
   const dialog=document.createElement('dialog');dialog.id='intakeSettingsPanel';dialog.setAttribute('aria-labelledby','projectChatSettingsTitle');
   dialog.innerHTML='<header class="historyHead"><h2 id="projectChatSettingsTitle">Chat settings</h2><button type="button" autofocus>Close</button></header><div id="projectChatSearchSettings"></div><p><a href="'+dest(p,'Settings')+'">Open project settings</a></p>';
   body.append(dialog);dialog.querySelector('header button').onclick=()=>dialog.close();dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
   void window.AutoPMFolderRag.renderProjectTools(dialog.querySelector('#projectChatSearchSettings'),p.id);return;
  }
  const dialog=document.createElement('dialog');
  dialog.id='intakeSettingsPanel';
  dialog.setAttribute('aria-labelledby','intakeSettingsTitle');
  dialog.innerHTML='<header class="historyHead"><h2 id="intakeSettingsTitle">Intake settings</h2><button type="button" autofocus>Close</button></header><div class="intakeSettingsFields"></div><p role="status"></p>';
  body.append(dialog);
  dialog.querySelector('header button').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault()});
  renderProjectSettings(p,dialog.querySelector('.intakeSettingsFields'),{saveIntake:intakeModel=>{
   if(!p&&!intakeModel){dialog.close();return}
   return work('',async()=>{
    const notice=dialog.querySelector(':scope > [role="status"]');
    const routeSequence=sequence;
    notice.textContent='Saving settings…';
    try{
     if(p)await api('features/'+p.id+'/intakesettings',{version:p.version,publicationEpoch:p.publicationEpoch,intakeModel});
     else throw Error('Create a Feature in a Project first.');
     if(routeSequence===sequence){
      dialog.close();
      await route();
      el('chatSettings')?.focus();
     }
    }catch(error){notice.textContent=error.message}
   });
  }});
  dialog.showModal();
 });
 if(intake){
  const blank=body.querySelector('.blankChat');if(blank)blank.textContent='What project would you like to start?';
  const panel=document.createElement('aside');
  panel.id='intakeOutlinePanel';
  panel.className='intakePanel';
  panel.setAttribute('aria-label','Project outline and questions');
  panel.tabIndex=0;
  if(c.draft){
   body.querySelector('.projectChat').classList.add('hasIntakePanel');
   el('transcript').before(panel);
   addOutlineDivider(panel);
   const outlineQuestions=c.draft.open_questions||[];
   const questions=outlineQuestions.filter(q=>q.status==='open'||!q.status);
   const questionList=questions.length
    ?'<ul>'+questions.map(q=>'<li>'+esc(q.text)+(q.blocking?' <strong>(Blocking)</strong>':'')+'</li>').join('')+'</ul>'
    :'<p class="muted">No open questions.</p>';
   const answered=outlineQuestions.filter(q=>q.status==='answered'&&q.answer?.trim());
   const answerList=answered.length
    ?details('Answered questions ('+answered.length+')','<dl class="outlineAnswers">'+
     answered.map(q=>'<dt>'+esc(q.text)+'</dt><dd>'+esc(q.answer)+'</dd>').join('')+'</dl>')
    :'';
   panel.innerHTML='<details id="proposedOutline" data-project="'+esc(key)+'"'+(outlineOpen?' open':'')+'>'+
    '<summary>Proposed outline</summary><p>'+esc(c.draft.goal)+'</p>'+
    c.draft.pages.map(d=>details(d.title,markdown(d.body))).join('')+
    (!c.finalized?btn('editOutline','Edit outline'):'')+
    '<div class="outlineQuestions"><h3>Open questions</h3>'+questionList+answerList+'</div></details>';
   on('editOutline',()=>{
    const field=document.createElement('textarea');field.rows=14;field.value=JSON.stringify(c.draft,null,2);field.setAttribute('aria-label','Outline JSON');
    const submit=document.createElement('button');submit.textContent='Save outline';
    submit.onclick=()=>{try{const outline=JSON.parse(field.value);action('editoutline',{outline},'Saving outline.')}catch{el('status').textContent='Enter valid outline JSON.'}};
    el('editOutline').replaceWith(field,submit);
   });
   if(el('setup')){
    if(p.state==='chat'&&!c.finalized)on('setup',()=>researchIntake());
    else on('setup',()=>action(p.state==='creating'?'resume':'setup',{},'Generating documentation.'));
   }
  }
  el('message').placeholder='Describe your feature or refine the draft…';
  if(p?.state==='creating'){body.querySelector('.chatBar').hidden=true}
  function researchIntake(ownerAnswers){
   return work('Researching outline pages.',async()=>{
    do{
     current=await api('features/'+p.id+'/researchoutline',{version:current.version,ownerAnswers});
     ownerAnswers=undefined;
    }while(!current.content.finalized&&!current.content.outlineResearch?.pending);
    await route();
   });
  }
  if(stagedResearch){
   const index=stagedResearch.bodies.length;
   panel.insertAdjacentHTML('afterbegin',section('Questions for '+c.draft.pages[index].title,
    stagedResearch.plan.ownerQuestions.map(question=>'<label>'+esc(question)+'<textarea data-intake-answer maxlength="1000"></textarea></label>').join('')+
    btn('stagedAnswers','Save answers and continue',true)));
   on('stagedAnswers',()=>researchIntake({index,values:[...body.querySelectorAll('[data-intake-answer]')].map(field=>field.value)}));
  }
  if(research){
   const page=c.draft.pages[Number(research.pageKey.slice(5))];
   const fields=research.ownerQuestions.map((question,i)=>'<p><label for="research-answer-'+i+'">'+esc(question)+'</label><br><textarea id="research-answer-'+i+'" required maxlength="1000" rows="2"></textarea></p>').join('');
   panel.insertAdjacentHTML('afterbegin',section('Questions for '+page.title,'<form id="research-answers"><p>Answer each question or enter "Defer" to leave it open in the guide.</p>'+fields+'<button class="primary" type="submit">Save answers and continue</button></form>'));
   el('research-answers').onsubmit=event=>{
    event.preventDefault();
    const answers=research.ownerQuestions.map((_,i)=>el('research-answer-'+i).value.trim());
    action('clarify',{pageKey:research.pageKey,answers},'Finalizing the page and researching the remaining pages.');
   };
  }
 }
 if(showPendingTurn)el('transcript').insertAdjacentHTML('beforeend',transcript([pending.turn]));
 if(pending)el('transcript').insertAdjacentHTML('beforeend','<div class="msg thinking" role="status">'+progressIcon+'Asking the project assistant\u2026</div>');
 const changeOrigin=p?.content?.settings?.changeOrigin;
 if(changeOrigin&&intake&&!c.history?.length&&!draft.text){
  draft.text=changeOrigin.objective+'\nExisting Feature '+changeOrigin.feature+' · request '+changeOrigin.id+
   '\nRelated stories '+changeOrigin.stories.join(', ')+' · Dependencies '+changeOrigin.dependencies.join(', ')+' · Documents '+changeOrigin.documents.join(', ');
 }
 const box=el('message');box.value=draft.text;box.readOnly=Boolean(pending);
box.oninput=()=>draft.text=box.value;
 if(!turns.length&&!pending)globalThis.AutoPMDesign?.startChat(body,box,intake);
 const chips=()=>{el('chips').innerHTML=draft.files.map((f,i)=>'<button data-index="'+i+'" aria-label="Remove '+esc(f.name)+'">'+esc(f.name)+' ×</button>').join('');el('chips').querySelectorAll('button').forEach(b=>b.onclick=()=>{draft.files.splice(Number(b.dataset.index),1);chips()})};chips();
 on('attach',()=>el('files').click());el('files').onchange=async e=>{try{
  const picked=[...e.target.files];if(draft.files.length+picked.length>3||draft.files.reduce((n,f)=>n+f.bytes,0)+picked.reduce((n,f)=>n+f.size,0)>12000)throw Error('Choose up to three text files totaling 12 KB.');
  const added=[];for(const f of picked){if(!/\.(txt|md|csv|json|log)$/i.test(f.name))throw Error('Choose TXT, Markdown, CSV, JSON or log files.');const text=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());if(!text.trim()||text.includes('\u0000'))throw Error('Choose a nonempty UTF-8 text file.');added.push({name:f.name,text,bytes:f.size})}
  draft.files.push(...added);chips();el('status').textContent='';
 }catch(err){el('status').textContent=err.message}finally{e.target.value=''}};
 const researchDraft=intake?()=>null:researchPanel(box,c,research=>action('ask',{research},'Updating research'),p.id);
 on('send',()=>work('',async()=>{
  const research=researchDraft();
  if(research){
   if(draft.files.length)throw Error('Remove attachments before public research.');
   current=await api('features/'+p.id+'/ask',{version:p.version,research});
   chatDrafts.delete(key);
   await route();return;
  }
  const msg=box.value.trim()||(draft.files.length?'Review the attached reference material.':'');if(!msg)throw Error('Enter a message.');
  const attachments=draft.files.map(({name,text})=>({name,text}));
  let id=p?.id,hash=location.hash,updated,error;
  pendingChat={key,index:turns.length,turn:{role:'user',content:msg,attachments}};
  chatDrafts.delete(key);
  renderChat(p,body);
  try{
   if(!id)throw Error('Choose a Feature first.');
   updated=await api('features/'+id+'/'+(intake?'message':'ask'),{version:p?.version||0,message:msg,attachments});
  }catch(e){
   error=e;
   if(id){try{updated=await api('features/'+id)}catch{}}
   const saved=(intake?updated?.content.history:updated?.content.questions)?.[turns.length];
   if(saved?.role!=='user'||saved.content!==msg)chatDrafts.set(id||key,draft);
  }finally{
   pendingChat=null;
   if(location.hash===hash||current?.id===id&&screen==='Chat'){
    if(updated){
     current=updated;
     const {content,...summary}=updated;
     list=[{...summary,archived:content.archived===true,finalized:Boolean(content.finalized),
      intake_reference:firstMessage(content.history)},...list.filter(row=>row.id!==id)];
    }
    render();
    if(error)throw error;
   }
  }
 }));
 if(intake&&draft.startProject&&!pending&&!turns.length){
  queueMicrotask(()=>{
   if(!box.isConnected||busy||!draft.startProject||current?.id!==key)return;
   delete draft.startProject;
   el('send').click();
  });
 }
 box.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();el('send').click()}};
 if(intake){
  el('resetChat').textContent='Leave chat';
  el('resetChat').hidden=Boolean(c.finalized||c.documentation);
 }
 on('resetChat',async()=>{
  const owner=current;
  const confirmed=await confirmWorkspaceAction(intake?'Leave this chat?':'Reset this conversation?',
   intake?'Return to the project and discard any unsent message and attachments.':'Start a fresh conversation for this feature. Any unsent message and attachments will be discarded.',
   intake?'Leave chat':'Reset chat');
  if(!confirmed||owner!==current||!body.querySelector('#resetChat'))return;
  return work('Starting a new conversation…',async()=>{
  if(intake){
   if(c.finalized||c.documentation)throw Error('This outline is saved. Open the feature from the sidebar instead of creating a duplicate.');
   window.history.replaceState(null,'',p?.projectId?'#projects/'+p.projectId:'#projects');
  }else await api('features/'+p.id+'/reset',{version:p.version});
  chatDrafts.delete(key);
  await route();
 });
 });
 on('historyChat',()=>{
  const history=el('historyList');
  const intakeTitle=d=>chatReference(
   /^untitled\b/i.test(d.name)?d.intake_reference:d.name,'Intake '+d.id.slice(0,8));
  const currentTitle=intake&&p
   ?intakeTitle({...p,intake_reference:firstMessage(turns)})
   :chatReference(firstMessage(turns),'Current conversation');
  const currentEntry=turns.length?historyEntry(currentTitle,p?.updated_at,'',turns):'';
  if(intake){
   const drafts=list.filter(d=>isIntake(d)&&!d.archived&&d.id!==p?.id);
   history.innerHTML=currentEntry+drafts.map(d=>historyEntry(intakeTitle(d),d.updated_at,
    '<a class="historyResume" href="#intake/'+esc(d.id)+'" aria-label="Resume intake" title="Resume intake">'+resumeIcon+'</a>')).join('')
    ||'<p>No saved intake conversations yet.</p>';
   history.querySelectorAll('.historyResume').forEach(a=>a.onclick=()=>el('historyDialog').close());
  }else{
   const saved=c.conversations||[];
   history.innerHTML=currentEntry+saved.map((a,i)=>historyEntry(
    chatReference(firstMessage(a.messages),'Conversation '+(saved.length-i)),a.at,
    '<button class="historyResume" data-restore="'+i+'" aria-label="Resume conversation" title="Resume conversation">'+resumeIcon+'</button>',a.messages)).join('')
    +(c.history?.length?historyEntry(chatReference(firstMessage(c.history),'Approved intake conversation'),null,'',c.history):'')
    ||'<p>No saved conversations yet.</p>';
   history.querySelectorAll('[data-restore]').forEach(b=>b.onclick=()=>{el('historyDialog').close();action('restore',{index:Number(b.dataset.restore)},'Resuming conversation…')});
  }
  el('historyDialog').showModal();
 });
 if(busy)body.querySelectorAll('button').forEach(b=>b.disabled=true);
 on('closeHistory',()=>el('historyDialog').close());const log=el('transcript');log.scrollTop=log.scrollHeight;
}
function activityDetail(detail){
 const {error,reason,...metadata}=detail||{};
 const messages=[error,reason].filter(value=>value!==undefined);
 const text=messages.map(value=>typeof value==='string'?value:JSON.stringify(value,null,2));
 if(Object.keys(metadata).length||!text.length)text.push(JSON.stringify(metadata,null,2));
 return text.join('\n\n');
}
function renderActivityLog(project,body,events=activity,live=true){
 let hasOlder=events.length===100;
 let loadingNewer=false;
 body.innerHTML=section('Project events',
  '<p id="activityRefreshProgress" role="status" hidden></p><div class="activityLogFilters">'+
  '<label>Search<input id="activitySearch" type="search" placeholder="Find an event, actor, or detail"></label>'+
  '<label>Category<select id="activityCategory"><option value="">All categories</option><option>Web Search</option><option>Artifact</option><option>Project</option></select></label>'+
  '<label>Artifact<select id="activityArtifact"></select></label>'+
  '<label>Sort by<select id="activityOrder"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="action">Activity name</option></select></label>'+
  '</div><p class="muted" id="activityCount" role="status"></p>'+
  '<div class="scroll"><table class="activityLogTable" aria-label="Project activity"><thead><tr>'+
  '<th scope="col">Date and time</th><th scope="col">Activity</th><th scope="col">Category</th>'+
  '<th scope="col">Artifact</th><th scope="col">Actor</th></tr></thead><tbody id="activityRows"></tbody></table></div>'+
  '<div id="activityPager">'+btn('older','Load older events')+'</div>');
 const artifactFilter=el('activityArtifact');
 const pager=el('activityPager');
 const allEvents=()=>[...(documentationClientEvents.get(project.id)??[]),...events];
 function updateArtifactOptions(){
  const selected=artifactFilter.value;
  const keys=[...new Set(allEvents().map(activityArtifact).filter(Boolean))]
   .sort((a,b)=>activityArtifactLabel(a).localeCompare(activityArtifactLabel(b)));
  artifactFilter.innerHTML='<option value="">All artifacts</option>'+keys.map(key=>
   '<option value="'+esc(key)+'">'+esc(activityArtifactLabel(key))+'</option>').join('');
  artifactFilter.value=keys.includes(selected)?selected:'';
 }
 function draw(){
  const query=el('activitySearch').value.trim().toLowerCase();
  const category=el('activityCategory').value,artifact=artifactFilter.value,order=el('activityOrder').value;
  const events=allEvents();
  const rows=events.map((event,index)=>{
   const key=activityArtifact(event);
   return {event,index,key,label:key?activityArtifactLabel(key):'',time:Date.parse(event.at),
    category:event.actor==='web search agent'?'Web Search':key?'Artifact':'Project'};
  }).filter(row=>(!category||category===row.category)&&(!artifact||artifact===row.key)&&
   (!query||[row.event.action,row.event.actor,row.category,row.label,JSON.stringify(row.event.detail)].join(' ').toLowerCase().includes(query)));
  rows.sort((a,b)=>{
   if(order==='oldest')return a.time-b.time||b.index-a.index;
   return (order==='action'?a.event.action.localeCompare(b.event.action):0)||b.time-a.time||a.index-b.index;
  });
  el('activityCount').textContent=rows.length+' of '+events.length+' loaded events';
  el('activityRows').innerHTML=rows.map(({event,label,category})=>'<tr><td>'+activityTime(event.at)+'</td>'+
   '<td><details><summary>'+esc(event.action)+(event.detail?.title?' · '+esc(event.detail.title):'')+
   '</summary>'+(event.action==='Started n8n lifecycle operation'&&/^https?:\/\//i.test(event.detail?.executionUrl||'')?
    '<p>'+link(event.detail.executionUrl,'Open in n8n')+'</p>':'')+
   '<pre>'+esc(activityDetail(event.detail))+'</pre></details></td>'+
   '<td>'+esc(category)+'</td><td>'+esc(label||'—')+'</td><td>'+esc(event.actor)+'</td></tr>').join('')||
   '<tr><td colspan="5">No matching events.</td></tr>';
  pager.hidden=!hasOlder;
 }
 el('activitySearch').oninput=draw;
 for(const id of ['activityCategory','activityArtifact','activityOrder'])el(id).onchange=draw;
 on('older',()=>work('Loading events.',async()=>{
  const older=await api('features/'+project.id+'/activity?before='+events.at(-1).id);
  if(!pager.isConnected)return;
  events.push(...older);
  hasOlder=older.length===100;
  updateArtifactOptions();
  draw();
 }));
 updateArtifactOptions();
 draw();
 const refreshStatus=el('activityRefreshProgress');
 async function drawRefreshProgress(snapshot){
  const message=documentationRefreshProgress(snapshot);
  if(refreshStatus.textContent!==message)refreshStatus.textContent=message;
  refreshStatus.hidden=!message;
  const newest=snapshot?.events?.[0]?.id;
  if(loadingNewer||newest==null||events.some(event=>String(event.id)===String(newest)))return;
  loadingNewer=true;
  try{
   const latest=await api('features/'+project.id+'/activity');
   if(!pager.isConnected)return;
   const ids=new Set(latest.map(event=>String(event.id)));
   events=[...latest,...events.filter(event=>!ids.has(String(event.id)))];
   updateArtifactOptions();
   draw();
  }catch{}
  finally{loadingNewer=false;}
 }
 if(live){
  drawRefreshProgress(dashboardSnapshot(project));
  startDashboardStream(project,drawRefreshProgress);
 }
}

function mountCalculatorBlockers(project,host){
 if(!project.planningLifecycle||!session?.login)return;
 const panel=document.createElement('section');panel.setAttribute('aria-label','Blocking Questions');host.append(panel);
 void renderBlockers(project,panel);
}
async function renderBlockers(project,host){
 if(window.planningSupportUI)return window.planningSupportUI.decisions(project,host,{api,esc});
 const base='features/'+project.id+'/blockers';
 let data;
 try{data=await api(base)}catch(e){host.textContent='Blocking Questions: '+e.message;return}
 if(!host.isConnected)return;
 const scopes=[...new Set(data.questions.map(q=>JSON.stringify(q.scope)))];
 host.innerHTML='<h2>Blocking Questions</h2><p>Project: '+esc(project.name)+'. Generated and manual answers require explicit review and approval. Complete approved answers release stories only after verified publication.</p><label>Status<select data-filter><option value="">All</option>'+['open','partial','confirmed','published','dismissed','superseded'].map(s=>'<option>'+s+'</option>').join('')+'</select></label><label>Scope<select data-scope><option value="">All project scopes</option>'+scopes.map(s=>'<option value="'+esc(s)+'">'+esc(s)+'</option>').join('')+'</select></label><p><button data-generate>Generate selected answers</button> <button data-all>Generate all outstanding in this feature / scope</button> <button data-bulk>Approve reviewed selected versions</button> <button data-retry>Retry pending operations</button></p><p data-message role="status"></p><div data-questions></div><details data-recovery><summary>Grooming failures and recovery</summary><pre>'+esc(JSON.stringify({batches:data.batches.filter(b=>b.state!=='processed'),stories:data.stories.filter(s=>s.failure)},null,2))+'</pre></details>';
 const generationPanel=document.createElement('details');generationPanel.innerHTML='<summary>Answer generation requests</summary>'+(data.generation_requests||[]).map(r=>'<p>'+esc(r.status)+' · '+r.selected_count+' questions'+(r.failure_reason?' · '+esc(r.failure_reason):'')+(r.status!=='succeeded'?'<button data-generation="'+r.id+'">Retry this requested generation</button>':'')+'</p>').join('');host.insertBefore(generationPanel,holds);
 const selected=new Set(),reviewed=new Map(),message=host.querySelector('[data-message]');
 let working=false;const run=async(action,body)=>{if(working)return;working=true;const buttons=[...host.querySelectorAll('button')].map(button=>({button,disabled:button.disabled}));buttons.forEach(({button})=>button.disabled=true);message.textContent='Working…';try{const result=await api(base+'/'+action,body);const recovery=result.recovery||(action==='recover'?result:null);const errors=recovery?[...recovery.batches,...recovery.publications,...recovery.stories].filter(x=>x.error):[];await renderBlockers(project,host);if(errors.length)host.querySelector('[data-message]').textContent=errors.map(x=>x.id+': '+x.error).join('; ');}catch(e){message.textContent=e.message}finally{working=false;buttons.forEach(({button,disabled})=>{if(button.isConnected)button.disabled=disabled})}};
 const draw=()=>{
  const status=host.querySelector('[data-filter]').value,scope=host.querySelector('[data-scope]').value;
  host.querySelector('[data-questions]').innerHTML=data.questions.filter(q=>(!status||q.state===status)&&(!scope||JSON.stringify(q.scope)===scope)).map(q=>'<details open data-question="'+q.id+'"><summary><input type="checkbox" data-select="'+q.id+'" '+(selected.has(q.id)?'checked':'')+'> '+esc(q.question)+' · '+esc(q.state)+'</summary><p>'+esc(q.reason)+'</p><p>Blocked requirement: '+esc(q.requirement)+'</p><p>Scope: '+esc(JSON.stringify(q.scope))+'</p><details><summary>Original context and validation</summary><pre>'+esc(JSON.stringify(q.origins||[],null,2))+'</pre></details><p>ID: '+esc(q.id)+'</p><p>Stories: '+q.stories.map(s=>providerLink('openproject','work_packages',s.story_id,'#'+s.story_id)+' ('+esc(s.state)+')').join(', ')+'</p><button data-one="'+q.id+'">Ask LLM</button><label>Manual / edited answer<textarea data-response>'+esc(q.answers.at(-1)?.content.response||'')+'</textarea></label><details><summary>Evidence, assumptions and implications</summary>'+['evidence','assumptions','uncertainties','implications','alternatives'].map(key=>'<label>'+esc(key)+' (one per line)<textarea data-'+key+'>'+esc((q.answers.at(-1)?.content[key]||[]).map(v=>typeof v==="string"?v:JSON.stringify(v)).join("\n"))+'</textarea></label>').join('')+'</details><label><input type="checkbox" data-complete> Answer completely addresses this scope (leave unchecked for partial answers)</label><button data-save="'+q.id+'">Save new manual proposal</button><button data-reopen="'+q.id+'">Reopen with reason</button><details><summary>Answer versions, review and publication</summary>'+q.answers.map(a=>'<article><p>Version '+a.version+' · '+esc(a.source)+' · '+esc(a.state)+' · '+(a.complete?'complete':'partial')+'</p><pre>'+esc(JSON.stringify(a.content,null,2))+'</pre><p>Publication: '+esc(data.publications.find(p=>p.answer_id===a.id)?.state||'not published')+'</p>'+data.approvals.filter(p=>p.answer_id===a.id).map(p=>'<p>'+esc(p.action)+' by '+esc(p.actor)+' at '+esc(p.created_at)+'</p>').join('')+(a.state==='proposed'?'<label><input type="checkbox" data-reviewed="'+a.id+'" '+(reviewed.has(a.id)?'checked':'')+'> I reviewed version '+a.version+' and its applicable scope</label><button data-approve="'+a.id+'">Approve version</button><button data-reject="'+a.id+'">Reject version</button>':'')+'</article>').join('')+'</details></details>').join('')||'<p>No matching blocking questions.</p>';
  host.querySelectorAll('[data-select]').forEach(e=>e.onchange=()=>e.checked?selected.add(e.dataset.select):selected.delete(e.dataset.select));
  host.querySelectorAll('[data-reviewed]').forEach(e=>e.onchange=()=>{const q=data.questions.find(q=>q.answers.some(a=>a.id===e.dataset.reviewed)),a=q.answers.find(a=>a.id===e.dataset.reviewed);if(e.checked)reviewed.set(a.id,{id:a.id,version:a.version,scope:q.scope,reviewed:true});else reviewed.delete(a.id)});
  host.querySelectorAll('[data-one]').forEach(e=>e.onclick=()=>run('generate',{key:crypto.randomUUID(),explicit:true,ids:[e.dataset.one]}));
  host.querySelectorAll('[data-save]').forEach(e=>e.onclick=()=>{const row=e.closest('[data-question]'),latest=data.questions.find(q=>q.id===e.dataset.save).answers.at(-1),parts=key=>row.querySelector('[data-'+key+']').value.split('\n').map(s=>s.trim()).filter(Boolean);return run('manual',{question_id:e.dataset.save,based_on_answer:latest?.id,complete:row.querySelector('[data-complete]').checked,content:{response:row.querySelector('[data-response]').value,...Object.fromEntries(['evidence','assumptions','uncertainties','implications','alternatives'].map(key=>[key,parts(key)]))}})});
  host.querySelectorAll('[data-approve]').forEach(e=>e.onclick=()=>{if(!reviewed.has(e.dataset.approve)){message.textContent='Review this exact version and scope first.';return}return run('decide',{action:'approve',answers:[reviewed.get(e.dataset.approve)]})});
  host.querySelectorAll('[data-reject]').forEach(e=>e.onclick=()=>{const a=data.questions.flatMap(q=>q.answers).find(a=>a.id===e.dataset.reject);return run('decide',{action:'reject',answers:[{id:a.id,version:a.version}]})});
  host.querySelectorAll('[data-reopen]').forEach(e=>e.onclick=async()=>{const reason=await confirmWorkspaceAction('Reopen this question?', 'Previously released stories will be flagged for review.', 'Reopen question',true);if(reason)return run('transition',{id:e.dataset.reopen,state:'open',reason})});
 };
 host.querySelector('[data-filter]').onchange=draw;host.querySelector('[data-scope]').onchange=draw;
 host.querySelector('[data-generate]').onclick=()=>run('generate',{key:crypto.randomUUID(),explicit:true,ids:[...selected]});
 host.querySelector('[data-all]').onclick=()=>{const scope=host.querySelector('[data-scope]').value;if(confirm('Generate proposals for outstanding questions in '+project.name+(scope?' / '+scope:' / all scopes')+'?'))return run('generate',{key:crypto.randomUUID(),explicit:true,...(scope?{scope:JSON.parse(scope)}:{})})};
 host.querySelector('[data-bulk]').onclick=()=>run('decide',{action:'approve',answers:[...reviewed.values()].filter(a=>data.questions.some(q=>selected.has(q.id)&&q.answers.some(v=>v.id===a.id)))});
 host.querySelectorAll('[data-generation]').forEach(e=>e.onclick=()=>{const request=data.generation_requests.find(r=>r.id===e.dataset.generation)?.request;if(request)return run('generate',{...request,explicit:true})});
 host.querySelector('[data-retry]').onclick=()=>run('recover',{});draw();
}
function startProjectInterview(form){
 form.closest('[data-view]').classList.add('projectDiscovery');
 const {description,name,workspaceId}=form.elements;
 const fields=form.querySelector('fieldset'),review=document.createElement('div');
 review.className='projectBrief';
 const idea=description.closest('label');
 idea.classList.add('projectIdea');
 idea.firstChild.textContent='What would you like to build?';
 description.setAttribute('aria-label','Describe your project');
 description.placeholder='Tell me about your idea, who it’s for and what you want to achieve.';
 description.required=true;
 description.rows=4;
 const panel=document.createElement('div');
 panel.className='projectInterview';
 panel.innerHTML='<div class="interviewActions"><button type="button" class="primary">Suggest a plan ↑</button>'+
  '<button type="button">Choose feature sets myself</button></div><p aria-live="polite"></p>';
 const choices=document.createElement('div');
 choices.className='projectInterview';
 choices.innerHTML='<strong>How would you like to manage development?</strong>'+
  '<div class="interviewActions"><button type="button">One development plan</button>'+
  '<button type="button">MVP + Enhancements</button><button type="button" hidden>Use suggested sets</button></div>'+
  '<label>Feature sets · one per line<textarea name="featureSets" required rows="3"></textarea></label>'+
  '<small>Rename, add or remove sets here. Each has its own feature chat. We’ll start with the first one.</small>';
 const picker=workspaceId.closest('label');
 fields.insertBefore(idea,picker.nextSibling);
 while(idea.nextElementSibling)review.append(idea.nextElementSibling);
 review.insertBefore(choices,name.closest('label').nextSibling);
 fields.append(panel,review);
 const sets=form.elements.featureSets,reply=panel.querySelector('p');
 reply.setAttribute('role','log');
 const [suggest,manual]=panel.querySelectorAll('button'),[single,split,restore]=choices.querySelectorAll('button');
 review.querySelector('button.primary').textContent='Create project and start chat';
 review.hidden=!sets.value;
 const choose=names=>{
  sets.value=names.join('\n');
  sets.dispatchEvent(new Event('input',{bubbles:true}));
 };
 single.onclick=()=>choose(['Development plan']);
 split.onclick=()=>choose(['MVP','Enhancements']);
 description.addEventListener('input',()=>description.setCustomValidity(''));
 const ready=()=>{
  description.setCustomValidity(description.value.trim()?'':'Describe your project first.');
  return workspaceId.reportValidity()&&description.reportValidity();
 };
 manual.onclick=()=>{
  if(!ready())return;
  review.hidden=false;
  if(!sets.value)single.click();
  name.focus();
  review.scrollIntoView({block:'nearest'});
 };
 suggest.onclick=async()=>{
  if(!ready())return;
  suggest.disabled=manual.disabled=true;
  description.readOnly=workspaceId.disabled=true;
  reply.textContent='Thinking about how to group the work…';
  try{
   const plan=await api('projects/plan',{workspaceId:workspaceId.value,description:description.value});
   if(!form.isConnected)return;
   reply.textContent=plan.summary;
   if(!name.value)name.value=plan.name;
   restore.hidden=false;
   restore.onclick=()=>choose(plan.sets);
   if(review.hidden)restore.click();
   else reply.textContent+=' Select “Use suggested sets” to replace your current list.';
  }catch{
   reply.textContent='I couldn’t generate a suggestion. Choose a single plan or split the work below, or try again.';
   if(!sets.value)choose(['Development plan']);
  }finally{
   description.readOnly=workspaceId.disabled=false;
   suggest.disabled=manual.disabled=false;
   review.hidden=false;
   if(form.isConnected)reply.scrollIntoView({block:'nearest'});
   if(form.isConnected)form.dispatchEvent(new Event('input',{bubbles:true}));
  }
 };
 description.onkeydown=event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){
   event.preventDefault();
   suggest.click();
  }
 };
 form.addEventListener('submit',event=>{
  if(review.hidden||suggest.disabled){
   event.preventDefault();
   event.stopImmediatePropagation();
  }
 },true);
}
const projectGuidanceFields={
 objectives:'Objectives',scope:'Scope',architecture:'Architecture, stack, Foundation and ADRs',
 design:'Project brand and design guidance',documentation:'Feature brief and document structure',
 code:'Code structure, dependencies and testing guidance'
};
const workspaceGuidanceFields={
 context:'Organization, brand and business context',
 design:'Shared design language, colors, typography and tone',
 documentation:'Preferred document and Feature brief structures',code:'Shared code and testing guidance',
 architecture:'Shared architecture guidance',objectives:'Shared objectives',scope:'Shared scope'
};
const guidanceDrafts=new Map();
function keepGuidanceDraft(form,key){
 const restore=guidanceDrafts.get(key);
 if(restore&&form.hasAttribute('data-enterprise-guidance'))form.dataset.dirty='true';
 if(restore)for(const field of form.elements){
  if(!field.name)continue;
  if(field.type==='checkbox')field.checked=Boolean(restore[field.name]);
  else if(Object.hasOwn(restore,field.name))field.value=restore[field.name];
 }
 form.addEventListener('input',()=>guidanceDrafts.set(key,Object.fromEntries(new FormData(form))));
}
function enterpriseGuidelinesHref(workspaceId){
 return '#settings/enterprise-guidelines'+(workspaceId?'/'+encodeURIComponent(workspaceId):'');
}
function guidanceSummary(g={},fields,description=''){
 const entries=Object.entries(fields).filter(([key])=>g[key]).map(([key,label])=>label+': '+g[key]);
 if(description)entries.unshift('Business and product context: '+description);
 if(g.preferLocal)entries.unshift('Project guidelines take precedence for new generation when it differs from Workspace defaults.');
 for(const reference of g.links||[])entries.push(reference.label+' | '+reference.url);
 return entries.join('\n')||'No guidelines provided yet.';
}
function guidanceEditor(g={},fields,workspace=false){
 const links=(g.links||[]).map(x=>x.label+' | '+x.url).join('\n');
 const examples=workspace?'Design system, brand book, shared docs, platform APIs or shared repositories.':
  'Paste links to existing repositories, designs, docs, prototypes, live apps or other references. Repository access is configured in Project connections and repositories.';
 return Object.entries(fields).map(([key,label])=>'<label>'+esc(label)+'<textarea name="'+key+'" maxlength="8000" placeholder="Optional">'+esc(g[key]||'')+'</textarea></label>').join('')+
  '<div class="guidanceReferences"><label>Reference links<textarea name="links" aria-describedby="guidanceLinksHelp">'+esc(links)+'</textarea></label>'+
  '<p class="muted" id="guidanceLinksHelp">'+examples+' Use one label | URL per line, up to 20. Use regular URLs without credentials or access signatures.</p></div>'+
  (workspace?'':'<label><input type="checkbox" name="preferLocal" class="projectGuidancePreference" '+(g.preferLocal?'checked':'')+'> Prefer project guidelines when they differ from Workspace defaults for new generation</label>');
}
function collectGuidance(values,fields){
 const guidance=Object.fromEntries(Object.keys(fields).map(key=>[key,values[key]]));
 guidance.links=values.links.split(/\r?\n/).filter(line=>line.trim()).map(line=>{
  const delimiter=line.lastIndexOf(' | ');
  const separator=delimiter<0?line.indexOf('|'):delimiter+1;
  if(separator<1||!line.slice(separator+1).trim())throw Error('Enter each reference as label | URL.');
  return {label:line.slice(0,separator).trim(),url:line.slice(separator+1).trim()};
 });
 if(values.preferLocal)guidance.preferLocal=true;
 return guidance;
}
const guidelineTopics={
 context:['Organization','Who do you serve, and what matters most to them?','We build scheduling tools for independent clinics. Receptionists need to book visits quickly, and patients need clear reminders. Use plain, reassuring language.'],
 objectives:['Objectives','What outcomes should every project work towards?','Reduce missed appointments by 15% this year. Measure attendance monthly and track how many patients reschedule without calling.'],
 scope:['Scope','What belongs in the product, and what stays outside it?','Cover booking, cancellations and reminders. Keep billing and clinical records outside the scheduling product. Confirm scope changes with the product owner.'],
 design:['Design & tone','Describe the visual style, interaction patterns and voice.','Use navy for primary actions and a warm white background. Pair status colors with text. Write short, direct confirmations such as “Your visit is booked.”'],
 documentation:['Documentation','What should a feature brief include?','Start with the patient or staff problem. Include the main workflow, exceptions and acceptance criteria. Close with unresolved decisions and their owners.'],
 architecture:['Architecture','Which technical boundaries should teams respect?','Keep scheduling separate from messaging. Publish a booking event when a visit changes. Record integration decisions and failure handling before implementation.'],
 code:['Code & testing','What should developers and reviewers check?','Validate booking times on the server. Test duplicate bookings, cancellations and daylight saving changes. Require a passing integration test before merging.'],
 links:['References','Enter one verified reference per line in the format Label | URL. Use up to 20 links without credentials or access tokens.','Design library | https://example.com/design']
};
function setupGuidelinePanel(form,endpoint,canEdit=true){
 const fields=form.querySelector('fieldset'),saveBar=form.querySelector('.settingsSaveBar');
 const status=saveBar.querySelector('[role=status]');
 const {add,select}=window.guideNavigation(fields,'Guideline section');
 for(const [key,[title,help,sample]] of Object.entries(guidelineTopics)){
  const field=form.elements[key];
  const page=document.createElement('div');
  page.className='guidePage';
  page.innerHTML='<h3>'+esc(title)+'</h3><p>'+esc(help)+'</p>'+
   '<div class="guideExample"><strong>Example</strong><p>'+esc(sample)+'</p></div>'+
   '<div class="guideTools"><label for="guide-'+key+'">Your '+(key==='links'?'references':'guideline')+'</label></div>'+
   '<div class="guideDraft" hidden><strong>AI suggestion</strong><p aria-live="polite"></p><div><button type="button" class="primary">Use draft</button><button type="button">Dismiss</button></div></div>';
  const label=field.closest('label');
  field.id='guide-'+key;
  field.removeAttribute('aria-describedby');
  field.placeholder=key==='links'?'Label | URL':'Write your guideline or add a few notes for AI…';
  field.rows=7;
  page.querySelector('.guideTools').after(field);
  label.remove();
  const tab=add(key,title,page);
  const mark=()=>tab.classList.toggle('hasGuidance',!!field.value.trim());
  mark();
  field.addEventListener('input',()=>{mark();status.textContent='Unsaved changes';});
  if(!canEdit){
   const text=document.createElement('p');
   text.className='guideReadOnly';
   text.textContent=field.value||'No guideline has been set for this section.';
   page.replaceChildren(page.querySelector('h3'),text);
   continue;
  }
  if(key==='links')continue;
  const generate=document.createElement('button');
  generate.type='button';generate.className='guideGenerate';
  generate.textContent='✦ Generate with AI';
  generate.setAttribute('aria-label','Generate '+title+' with AI');
  page.querySelector('.guideTools').append(generate);
  const hint=document.createElement('small');
  hint.textContent=key==='context'?'AI uses your notes. Leave blank for a starting template.':'AI uses your organization guideline and the notes above.';
  field.after(hint);
  const preview=page.querySelector('.guideDraft'),message=preview.querySelector('p');
  const [apply,dismiss]=preview.querySelectorAll('button');
  dismiss.onclick=()=>{preview.hidden=true;generate.focus();};
  apply.onclick=()=>{
   field.value=message.textContent;
   field.dispatchEvent(new Event('input',{bubbles:true}));
   preview.hidden=true;field.focus();
  };
  generate.onclick=async()=>{
   if(generate.disabled)return;
   generate.disabled=true;
   preview.hidden=false;apply.hidden=dismiss.hidden=true;
   message.textContent='Writing a suggestion…';
   preview.scrollIntoView({block:'nearest'});
   try{
    const response=await api(endpoint+'/draft',{field:key,notes:field.value,context:key==='context'?'':form.elements.context.value});
    if(!form.isConnected)return;
    if(!response?.text)throw Error('No draft returned. Try again.');
    message.textContent=response.text;
    apply.hidden=false;
   }catch(error){message.textContent=error.message||'Unable to generate a draft. Try again.';}
   finally{
    generate.disabled=false;dismiss.hidden=false;
    if(form.isConnected&&!page.hidden&&!preview.hidden)preview.scrollIntoView({block:'nearest'});
   }
  };
 }
 fields.querySelector('.guidanceReferences')?.remove();
 fields.insertAdjacentElement('afterend',saveBar);
 saveBar.querySelector('button').textContent='Save guidelines';
 select('context');
}

async function renderEnterpriseGuidelines(host,requestedWorkspace,inPanel=false){
 const seq=sequence;
 host.innerHTML='<div data-workspace-selection></div><div data-enterprise-editor></div>';
 const selection=host.querySelector('[data-workspace-selection]'),editor=host.querySelector('[data-enterprise-editor]');
 if(!inPanel){selection.className='prefCard';editor.className='prefCard';}
 const showError=(target,error,retry)=>{
  const status=document.createElement('p'),button=document.createElement('button');
  status.setAttribute('role','status');status.textContent=error.message;
  button.type='button';button.textContent='Retry loading';button.onclick=retry;target.replaceChildren(status,button);
 };
 const load=async()=>{
  selection.textContent='Loading Workspaces…';
  try{
   const workspaces=await api('workspaces');
   if(seq!==sequence)return;
   editor.hidden=!workspaces.length;
   if(!workspaces.length){selection.textContent='No accessible workspaces. Ask an administrator for membership.';return;}
   const selected=workspaces.length===1?workspaces[0]:workspaces.find(w=>w.workspaceId===(requestedWorkspace||session.workspaceId));
   if(!selected||(requestedWorkspace&&selected.workspaceId!==requestedWorkspace)){
    selection.textContent='Workspace unavailable. Open Enterprise guidelines from this installation.';
    return;
   }
   selection.dataset.workspace=selected.workspaceId;
   selection.dataset.name=selected.name;
   selection.hidden=true;
   await loadEditor(selected.workspaceId);
  }catch(error){if(seq===sequence)showError(selection,error,load);}
 };
 const loadEditor=async workspaceId=>{
  editor.textContent='Loading Enterprise Guidelines…';
  const endpoint='workspaces/'+workspaceId+'/guidance';
  try{
   const record=await api(endpoint);
   if(seq!==sequence||!editor.isConnected||selection.dataset.workspace!==workspaceId)return;
   const scope=document.createElement('h3');
   scope.textContent=record.canEdit?'Workspace guidelines':'Workspace guidelines · Read only';
   editor.innerHTML='<form data-enterprise-guidance><fieldset class="settingsFields">'+
    guidanceEditor(record.guidance,workspaceGuidanceFields,true)+
    '<div class="settingsSaveBar"><p role="status"></p><button class="primary">Save Enterprise Guidelines</button></div></fieldset></form>';
   const form=editor.querySelector('form'),fieldset=form.querySelector('fieldset'),status=form.querySelector('[role=status]');
   const draftKey=JSON.stringify([session.login,'enterprise',workspaceId]);
   if(record.canEdit)keepGuidanceDraft(form,draftKey);
   setupGuidelinePanel(form,endpoint,record.canEdit);
   if(!record.canEdit){
    form.querySelector('.settingsSaveBar').replaceChildren(scope);
    form.onsubmit=event=>event.preventDefault();
    return;
   }
   editor.dataset.workspace=workspaceId;
   form.oninput=()=>form.dataset.dirty='true';
   if(!inPanel){
    form.querySelector('.settingsSaveBar').prepend(scope);
    if(!Object.values(record.guidance||{}).some(value=>value?.length))form.querySelector('.settingsSaveBar').insertAdjacentHTML('afterend','<p>No guidance yet. Add only the defaults this workspace should share.</p>');
    const discard=document.createElement('button');
    discard.type='button';discard.textContent='Discard';
    discard.onclick=()=>{guidanceDrafts.delete(draftKey);void loadEditor(workspaceId);};
    status.after(discard);
    window.AutoPMDesign.positionSave(form);
   }
   form.onsubmit=async event=>{
    event.preventDefault();if(fieldset.disabled)return;
    const values=Object.fromEntries(new FormData(form));
    const draft=guidanceDrafts.get(draftKey);
    fieldset.disabled=true;form.querySelectorAll('.settingsSaveBar button').forEach(b=>b.disabled=true);status.textContent='Saving…';
    try{
     const result=await api(endpoint,{guidance:collectGuidance(values,workspaceGuidanceFields)});
     if(guidanceDrafts.get(draftKey)===draft)guidanceDrafts.delete(draftKey);
     if(seq!==sequence||!form.isConnected)return;
     for(const key of Object.keys(workspaceGuidanceFields))form.elements[key].value=result.guidance[key]||'';
     form.elements.links.value=(result.guidance.links||[]).map(link=>link.label+' | '+link.url).join('\n');
     form.removeAttribute('data-dirty');status.textContent='Enterprise Guidelines saved.';
    }catch(error){status.textContent=error.message+' You can edit your draft and retry.';}
    finally{fieldset.disabled=false;form.querySelectorAll('.settingsSaveBar button').forEach(b=>b.disabled=false);}
   };
  }catch(error){if(seq===sequence&&selection.dataset.workspace===workspaceId)showError(editor,error,()=>loadEditor(workspaceId));}
 };
 await load();
}
function attachProjectGuidelines(host){
 const toolbar=host.querySelector('[data-view="Projects"] .directoryTools');
 const trigger=document.createElement('button');
 trigger.type='button';
 trigger.className='projectGuidelinesButton';
 trigger.textContent='Enterprise Guidelines';
 trigger.setAttribute('aria-haspopup','dialog');
 toolbar.append(trigger);
 let selected='';
 trigger.onclick=()=>{
  const dialog=document.createElement('dialog');
  dialog.className='projectGuidelines';
  dialog.setAttribute('aria-labelledby','projectGuidelinesTitle');
  dialog.innerHTML='<header><h2 id="projectGuidelinesTitle">Enterprise Guidelines</h2>'+
   '<button type="button" autofocus aria-label="Close Enterprise Guidelines">×</button></header><div class="guidelinesContent"></div>';
  host.append(dialog);
  dialog.querySelector('button').onclick=()=>{dialog.close();if(dialog.isConnected)cleanup();};
  dialog.onclick=event=>{if(event.target===dialog&&event.clientX<dialog.getBoundingClientRect().left)dialog.close();};
  const cleanup=()=>{
   dialog.onclose=null;
   selected=dialog.querySelector('[data-workspace-selection]')?.dataset.workspace??selected;
   dialog.remove();
   if(trigger.isConnected)trigger.focus();
  };
  dialog.onclose=cleanup;
  dialog.showModal();
  void renderEnterpriseGuidelines(dialog.querySelector('.guidelinesContent'),selected,true);
 };
}
function featureDestination(item){
 return 'OpenProject · '+(item.trackerDestination||'Unconfigured')+' · '+(item.trackerMode==='override'?'Custom':'Inherited');
}
function directoryRow(href,name,archived,detail,actions='',feature){
 if(!href.startsWith('#projects/'))return '<tr class="directoryRow" data-state="'+(archived?'archived':'active')+'">'+
  '<th scope="row"><a href="'+esc(href)+'">'+esc(name)+'</a><span class="opSummary" data-feature="'+esc(feature.featureId)+'">'+esc(featureDestination(feature))+'</span></th>'+
  '<td class="directoryState">'+esc(archived?'Archived':String(detail||'Active').replace(/[_-]+/g,' ').replace(/\b[a-z]/g,c=>c.toUpperCase()))+'</td><td class="directoryAction">'+actions+'</td></tr>';
 const icon=href.startsWith('#projects/')?
  '<svg class="projectStateIcon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">'+
  (archived?'<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v11h14V9M10 13h4"/>':'<circle cx="12" cy="12" r="8" fill="currentColor" stroke="none"/>')+'</svg>':
  '<span aria-hidden="true">'+esc(Array.from(name)[0]||'')+'</span>';
 return '<article class="directoryRow" data-state="'+(archived?'archived':'active')+'">'+
  '<a href="'+esc(href)+'">'+icon+esc(name)+'</a>'+
  (href.startsWith('#projects/')?(archived?'':'<small>'+esc(detail)+'</small>')+'<small class="projectStatus">'+(archived?'Archived':'Active')+'</small>':'<small>'+esc(archived?'Archived':detail||'Active')+'</small>')+actions+'</article>';
}
function directoryList(title,rows,create){
 const content=title==='Features'?'<table aria-label="Features"><thead><tr><th scope="col">Feature</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead><tbody>'+rows.join('')+'</tbody></table>':rows.join('');
 const features=title==='Features', noun=features?'Feature':'project';
 const listName=features?'Features':title.toLowerCase();
 return '<nav class="directoryNav" aria-label="'+title+' navigation"></nav><div data-view="'+title+'">'+
  '<div class="directoryTools" role="search"><input type="search" placeholder="Find '+listName+'" aria-label="Find '+listName+'">'+
  '<select aria-label="'+(features?'Filter By Status':'Filter by status')+'"><option value="">All '+(features?'Statuses':'statuses')+'</option><option value="active">Active</option><option value="archived">Archived</option></select>'+
  (create?'<button type="button" class="primary">+ New '+noun+'</button>':'')+'</div>'+
  (rows.length?'<div class="directoryRows">'+content+'</div>':'<section class="firstRun"><h2>No '+listName+(features?' Yet':' yet')+'</h2><p>'+
   (create?(noun==='project'?'Start with a project for your product or team. Add a feature to plan your first change.':'Create a feature to start a conversation and build a plan.'):'Ask a workspace administrator for access.')+'</p></section>')+
  '<p role="status" class="directoryResult"></p></div>';
}
function mountScopedManager(target,context,locked){
 if(!target||target.hasChildNodes())return;
 target.classList.add('scopedManager');
 const manager=document.createElement('div');
 manager.id='settings-integrations';
 target.append(manager);
 void window.mountIntegrationManager(manager,{...session,admin:session.admin&&!locked},api,context);
}
function projectSettingsMarkup(project,form,items){
 const archived=!!project.archivedAt,locked=archived||project.canManage===false;
 const general=form('general',
  '<div class="identityFields"><label>Project Name <small>Required</small><input name="name" required maxlength="160" value="'+esc(project.name)+'"></label>'+
  '</div>'+
  '<div class="projectDescription"><header><label for="projectDescription">Description</label></header>'+
  '<textarea id="projectDescription" name="description" maxlength="4000" rows="4" placeholder="What are you building and who is it for?">'+esc(project.description||'')+'</textarea></div>',
  'Save Details',locked);
 const lifecycle=project.canManage===false?'':'<div class="settingsLine lifecycle"><div><h3>'+(archived?'Restore Project':'Archive Project')+'</h3><p>'+
  (archived?'Return this project to the active list.':'Move this project and its features to the archive. You can restore it later.')+'</p></div>'+
  form(archived?'unarchive':'archive','',archived?'Restore Project':'Archive Project')+'</div>';
 return '<div data-view="Project Settings" class="projectPreferences projectReview"><h2>Project Settings</h2>'+
  '<div class="reviewGrid"><div><div class="reviewCard general"><h3>General</h3>'+general+
  '<p>'+(locked?'These project details are read-only.':'The description gives the assistant context.')+'</p></div>'+lifecycle+'</div>'+
  '<div><div class="reviewCard opSettings"></div></div></div></div>'+
  '<div data-view="Integrations Manager" class="projectPreferences projectReview" hidden>'+
  '<div class="projectIntegrations"><div class="projectIntegrationHeader"><h2>Integrations Manager</h2></div>'+
  '<p>Shared connections are available to features in this project.</p><div data-project-manager></div><div data-project-keys></div></div></div>';
}

function addProjectDraft(form,project,key,input,page,head){
  const generate=document.createElement('button');
  generate.type='button';generate.className='generateAnswer';generate.textContent='✦ Generate with AI';
  head.append(generate);
  const preview=document.createElement('div');
  preview.className='answerPreview';preview.hidden=true;
  preview.innerHTML='<strong>AI Suggestion</strong><p aria-live="polite"></p><button type="button">Use Answer</button> <button type="button">Dismiss</button>';
  page.append(preview);
  const message=preview.querySelector('p'),[apply,dismiss]=preview.querySelectorAll('button');
  dismiss.onclick=()=>{preview.hidden=true;generate.focus();};
  apply.onclick=()=>{
   input.value=message.textContent;input.dispatchEvent(new Event('input',{bubbles:true}));
   preview.hidden=true;input.focus();
  };
  generate.onclick=async()=>{
   if(generate.disabled)return;
   const before=input.value;
   generate.disabled=true;preview.hidden=false;apply.hidden=dismiss.hidden=true;
   message.textContent='Drafting an answer…';
   try{
    const result=await api('projects/'+project.projectId+'/guidance/draft',{
     field:key,name:key==='description'?form.elements.name.value:project.name,context:key==='description'?'':project.description||'',notes:before
    });
    if(!result?.text?.trim()||result.text.length>input.maxLength)throw Error('No usable answer returned. Try again.');
    message.textContent=result.text;apply.hidden=false;
   }catch(error){message.textContent=error.message||'Could not generate an answer. Try again.';}
   finally{
    generate.disabled=false;dismiss.hidden=false;
    if(form.isConnected&&!page.hidden)preview.scrollIntoView({block:'nearest'});
   }
  };
}

function setupProjectGuidance(form,project){
 const fields=form.querySelector('fieldset'),control=key=>form.elements.namedItem(key);
 const readonly=fields.disabled||project.canManage===false;
 fields.disabled=readonly;
 const topics={
  objectives:['Objectives','What outcomes matter most, and how will you measure success?'],
  scope:['Scope','What belongs in this project and what should stay outside it?'],
  design:['Design & Tone','Describe the visual style, interaction patterns and voice.'],
  architecture:['Architecture','Describe the technical boundaries, integrations and key decisions.'],
  documentation:['Documentation','What should each feature brief and its supporting documents cover?'],
  code:['Code & Testing','Set expectations for implementation, review and testing.'],
  links:['References','Add one reference per line as Label | URL. Use up to 20 links without credentials or access tokens.']
 };
 const shell=document.createElement('div');
 shell.className='projectWriter';
 shell.innerHTML='<nav aria-label="Project guidelines topics"><strong>Project Guidelines</strong><select aria-label="Choose a topic"></select></nav><div class="writingArea"></div>';
 const nav=shell.querySelector('nav'),mobile=nav.querySelector('select'),area=shell.lastElementChild;
 const details=fields.querySelector('details'),save=fields.querySelector('button'),preference=control('preferLocal').closest('label');
 const pages=new Map();
 function show(key){
  mobile.value=key;
  for(const [id,{page,button}] of pages){
   page.hidden=id!==key;
   button.setAttribute('aria-pressed',String(id===key));
  }
 }
 mobile.onchange=()=>show(mobile.value);
 for(const [key,[title,help]] of Object.entries(topics)){
  const input=control(key),button=document.createElement('button'),page=document.createElement('div');
  button.type='button';button.textContent=title;button.onclick=()=>show(key);
  nav.append(button);mobile.add(new Option(title,key));
  page.className='writingPage';
  page.innerHTML='<header><h3>'+esc(title)+'</h3></header><p>'+esc(help)+'</p>';
  const head=page.firstElementChild;
  input.removeAttribute('aria-describedby');
  input.setAttribute('aria-label',key==='description'?'Business and product context':title);
  input.placeholder=key==='links'?'Label | https://…':'Write your answer or add notes for AI…';
  const counter=document.createElement('small');
  const update=()=>{
   button.classList.toggle('filled',!!input.value.trim());
   counter.textContent=input.maxLength>0?input.value.length+' / '+input.maxLength:'';
  };
  input.addEventListener('input',update);update();
  const oldLabel=input.closest("label");
  page.append(input,counter);oldLabel.remove();area.append(page);pages.set(key,{page,button});
  if(readonly||key==='links')continue;
  addProjectDraft(form,project,key,input,page,head);
 }
 details.remove();
 const footer=document.createElement('div');
 footer.className='writerActions';
 preference.lastChild.textContent=' Prefer project guidelines over workspace defaults';
 footer.append(preference);
 if(save){save.textContent='Save Guidelines';footer.append(save);}
 fields.append(area,footer);
 form.prepend(shell);shell.append(fields);
 show('objectives');
}


const projectConversations=new Map();
function setupProjectChat(panel,project){
 const key=JSON.stringify([session.login,project.projectId]);
 const state=projectConversations.get(key)||{turns:[],past:[],draft:'',files:[]};
 projectConversations.set(key,state);
 const get=id=>panel.querySelector('#'+id);
 const box=get('message'),send=get('send'),log=get('transcript'),files=get('files');
 const settings=get('chatSettings');
 settings.title='Project Settings';settings.setAttribute('aria-label',settings.title);
 settings.onclick=()=>panel.parentElement.querySelector('.directoryNav button:last-child').click();
 box.maxLength=8000;box.placeholder='Message this project…';
 const resize=()=>{box.style.height='auto';box.style.height=Math.min(180,box.scrollHeight)+'px';};
 box.value=state.draft;
 box.oninput=()=>{state.draft=box.value;resize();};
 box.onkeydown=e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();send.click();}
 };
 function paint(){
  if(!panel.isConnected)return;
  log.innerHTML=state.turns.map(chatTurn).join('')+(state.pending?'<p role="status">Thinking…</p>':'')+
   (state.error?'<p role="alert">'+esc(state.error)+'</p>':'');
  if(!state.turns.length&&!state.pending&&!state.error){
   log.innerHTML='<div class="blankChat"></div>';
   globalThis.AutoPMDesign?.startChat(panel,box,false,false,true);
  }
  send.disabled=get('resetChat').disabled=get('attach').disabled=box.readOnly=!!state.pending;
  if(box.value!==state.draft)box.value=state.draft;
  get('chips').replaceChildren();
  state.files.forEach((file,index)=>{
   const chip=document.createElement('button');chip.type='button';chip.textContent=file.name+' ×';
   chip.onclick=()=>{state.files.splice(index,1);paint();};
   get('chips').append(chip);
  });
  if(!panel.hidden){resize();log.scrollTop=log.scrollHeight;}
 }
 state.refresh=paint;
 panel.addEventListener('showchat',paint);
 get('attach').onclick=()=>files.click();
 files.onchange=async()=>{
  try{
   const chosen=[...files.files];
   if(chosen.some(f=>!/[.](txt|md|csv|json|log)$/i.test(f.name))||
      [...state.files,...chosen].reduce((n,f)=>n+f.size,0)>24000)throw Error('Attach text files totaling 24 KB or less.');
   state.files.push(...await Promise.all(chosen.map(async f=>({name:f.name,size:f.size,text:await f.text()}))));
   state.error='';
  }catch(error){state.error=error.message;}
  files.value='';paint();
 };
 send.onclick=async()=>{
  const text=box.value.trim();
  if(!text||state.pending)return;
  const turn={role:'user',content:text,attachments:state.files};
  const messages=[...state.turns,turn].slice(-9).map(m=>({role:m.role,content:m.content+
   (m.attachments||[]).map(f=>'\n\n'+f.name+'\n'+f.text).join('')}));
  state.turns.push(turn);state.pending=true;state.error='';state.files=[];state.draft=box.value='';paint();
  try{
   const reply=await api('projects/'+project.projectId+'/chat',{messages});
   if(!reply?.text)throw Error('No response received. Try again.');
   state.turns.push({role:'assistant',content:reply.text});
  }catch(error){
   state.turns.pop();state.error=error.message;
   state.draft=text;state.files=turn.attachments;
  }finally{
   state.pending=false;state.refresh?.();
  }
 };
 get('resetChat').onclick=()=>{
  if(state.pending)return;
  if(state.turns.length)state.past.unshift(state.turns);
  state.turns=[];state.error='';state.draft=box.value='';state.files=[];paint();box.focus();
 };
 get('historyChat').onclick=()=>{
  const history=get('historyList');
  history.innerHTML='<p>Conversations in this tab for this project.</p>';
  for(const turns of [state.turns,...state.past].filter(t=>t.length)){
   const entry=document.createElement('details');
   entry.innerHTML='<summary>'+esc(turns[0].content.slice(0,90))+'</summary>'+turns.map(chatTurn).join('');
   history.append(entry);
  }
  get('historyDialog').showModal();
 };
 get('closeHistory').onclick=()=>get('historyDialog').close();
 paint();
}

async function hierarchyPage(id,seq,view){
 if(id&&!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid Project link.');
 const path=id?'projects/'+id:'projects';
 const [record,items,rows]=await Promise.all([api(path),api(id?path+'/features':'workspaces'),api('features')]);
 if(seq!==sequence)return;
 list=rows;sidebar(id?[record]:record);
 const host=el('body'),p=id?record:{},archived=Boolean(p.archivedAt);
 el('title').textContent=id?p.name+(archived?' · Archived':''):'Projects';
 const createWorkspaces=id?[]:items.filter(w=>w.canCreateProject!==false);
 const form=(key,inner,label,disabled=false)=>'<form data-hierarchy="'+key+'"><fieldset class="settingsFields" '+(disabled?'disabled':'')+'>'+inner+(disabled?'':'<button class="primary">'+label+'</button>')+'</fieldset><p role="status"></p></form>';
 const nameInput=value=>'<label>Name<input required name="name" maxlength="160" value="'+esc(value||'')+'"></label>';
 const projectForm=id?form('project','<details>'+guidanceEditor(p.guidance,projectGuidanceFields)+'</details>','Save Guidelines',archived||p.canManage===false):form('project',('<label>Workspace<select required name="workspaceId">'+createWorkspaces.map(w=>'<option value="'+esc(w.workspaceId)+'">'+esc(w.name)+'</option>').join('')+'</select></label>')+
 nameInput(p.name)+'<label>Business and product context<textarea name="description" maxlength="4000">'+esc(p.description||'')+'</textarea></label>'+'<details '+(id?'open':'')+'><summary>Writing and planning guidelines</summary>'+guidanceEditor(p.guidance,projectGuidanceFields)+'</details>',id?'Save Project':'Create Project',archived);
 if(!id){
  const counts=new Map();
  for(const f of rows)if(!f.archived)counts.set(f.projectId,(counts.get(f.projectId)||0)+1);
  const activeRows=[],archivedRows=[];
  for(const r of record){
   const count=counts.get(r.projectId)||0;
   const group=r.archivedAt?archivedRows:activeRows;
   group.push(directoryRow('#projects/'+r.projectId,r.name,r.archivedAt,count+' active feature'+(count===1?'':'s'),
    r.archivedAt&&r.canManage!==false?'<button type="button" class="restoreProject" data-project-restore="'+esc(r.projectId)+'">Restore project</button>':''));
  }
  const projectRows=activeRows.concat(archivedRows);
  if(activeRows.length&&archivedRows.length)projectRows.splice(activeRows.length,0,'<div class="projectDivider" role="separator">Archived</div>');
  host.innerHTML=directoryList('Projects',projectRows,createWorkspaces.length)+
   (createWorkspaces.length?'<div data-view="New project">'+section('New Project',projectForm)+'</div>':'');
  if(!record.length&&createWorkspaces.length)host.querySelector('.firstRun').insertAdjacentHTML('beforeend',
   '<ol class="startSteps"><li>Describe your idea</li><li>Choose your feature sets</li><li>Start planning in chat</li></ol>');
  globalThis.AutoPMDesign?.directory(host,record.length,createWorkspaces.length);
  if(createWorkspaces.length>1){
   const picker=host.querySelector('[name=workspaceId]');
   picker.insertAdjacentHTML('afterbegin','<option value="">Choose a Workspace</option>');picker.value='';
  }
  attachProjectGuidelines(host);
 }else{
  const featureRows=items.map(f=>directoryRow(dest({id:f.featureId,state:f.state}),f.name,f.archived,f.state,
   archived||f.archived?'':'<details><summary>Edit</summary>'+form('rename/'+f.featureId,nameInput(f.name),'Rename Feature')+form('archive/'+f.featureId,'','Archive Feature')+'</details>',f));
  host.innerHTML=directoryList('Features',featureRows,!archived)+
   '<div data-view="Reports"><div data-project-reports></div></div>'+
   (archived?'':'<div data-view="New feature">'+section('New Feature','<p>Give the feature a name, then describe the outcome in chat.</p>'+form('feature',nameInput(''),'Create Feature'))+'</div>')+
   '<div data-view="Guidelines">'+section('Workspace defaults','<p><a href="'+esc(enterpriseGuidelinesHref(p.workspaceId))+
    '">Enterprise Guidelines ↗</a></p><pre style="white-space:pre-wrap">'+esc(guidanceSummary(p.workspaceGuidance?.guidance,workspaceGuidanceFields))+'</pre>')+
   projectForm+(archived?'':'<details class="guidanceSources"><summary>Source Material</summary><div data-project-sources></div></details>')+'</div>'+
   projectSettingsMarkup(p,form,items);
  const chat=document.createElement('div');
  chat.dataset.view='Chat';
  chat.innerHTML='<div><div class="chatActions" role="group" aria-label="Conversation controls"><button id="historyChat">Conversation History</button><button id="resetChat">Reset Chat</button></div><div id="transcript" tabindex="0" aria-label="Project messages"></div>'+chatComposerMarkup()+'</div>';
  host.querySelector('[data-view="Features"]').before(chat);
  setupProjectChat(chat,p);
  let foundationPanel;
  const settingsTracker=host.querySelector('.opSettings');
  if(p.canManage!==false&&window.projectFoundationPanel){
   const select=label=>[...host.querySelectorAll('.directoryNav button')].find(b=>b.textContent===label)?.click();
   const endpoint=path+'/foundation';
   foundationPanel=window.projectFoundationPanel(host,{
    projectId:p.projectId,
    load:()=>api(endpoint),save:body=>api(endpoint,body),
    featureName:key=>items.find(f=>f.featureId===key)?.name||key,
    openSources:()=>{select('Guidelines');const sources=host.querySelector('details.guidanceSources');if(sources){sources.open=true;sources.scrollIntoView();}},
    openChat:questions=>{select('Chat');const box=chat.querySelector('#message');box.value='Help me review the Project Foundation. '+questions.map(q=>typeof q==='string'?q:q.key).join('\n');box.dispatchEvent(new Event('input'));box.focus();},
    review:key=>{const item=items.find(f=>f.featureId===key);if(item)location.hash=dest({id:key,state:item.state});}
   });
  }
  const reports=host.querySelector('[data-project-reports]');
  reports.parentElement.addEventListener('showreports',()=>{
   void window.AutoPMReports.overview(reports,api,'project',p.projectId);
  },{once:true});
  globalThis.AutoPMDesign?.directory(host,items.length,!archived,view);
  const sources=host.querySelector('[data-project-sources]');
  if(sources)void window.AutoPMFolderRag?.renderProjectSources(sources,p.projectId);
  function bindingChanged(binding){
   void foundationPanel?.reloadFoundation?.();
   for(const row of host.querySelectorAll('.opSummary')){
    const item=items.find(f=>f.featureId===row.dataset.feature);
    if(item&&item.trackerMode!=='override'){
     item.trackerDestination=trackerLabel(binding.effective);
     row.textContent=featureDestination(item);
    }
   }
  }
  void renderTrackerSettings(settingsTracker,p,null,bindingChanged);

  const integrations=host.querySelector('[data-view="Integrations Manager"]');
  const showManager=()=>{
   const locked=archived||p.canManage===false;
   mountScopedManager(integrations.querySelector('[data-project-manager]'),{projectId:p.projectId,name:p.name},locked);
   const keys=integrations.querySelector('[data-project-keys]');
   if(!locked&&!keys.hasChildNodes())renderProjectApiKeys(p,keys);
  };
  integrations.addEventListener('showintegrations',showManager);
  if(!integrations.hidden)showManager();
 }
 for(const button of host.querySelectorAll('[data-project-restore]')){
  button.onclick=()=>work('Restoring project.',async()=>{
   button.disabled=true;
   try{await api('projects/'+button.dataset.projectRestore+'/unarchive',{});await route();}
   finally{button.disabled=false;}
  });
 }
 for(const node of host.querySelectorAll('form[data-hierarchy]')){
  const actionKey=node.dataset.hierarchy;
  const draftKey=JSON.stringify([session.login,'hierarchy',id||'new',actionKey]);
  if(!node.querySelector('fieldset').disabled)keepGuidanceDraft(node,draftKey);
  if(id&&actionKey==='project')setupProjectGuidance(node,p);
  if(id&&(actionKey==='project'||actionKey==='general')){
   node.addEventListener('input',()=>{node.querySelector('[role=status]').textContent='Unsaved changes';});
  }
  if(actionKey==='general'&&!node.querySelector('fieldset').disabled){
   const page=node.querySelector('.projectDescription');
   addProjectDraft(node,p,'description',node.elements.description,page,page.querySelector('header'));
  }
  if(!id){
   const picker=node.elements.workspaceId;
   if(createWorkspaces.length===1)picker.value=createWorkspaces[0].workspaceId;
   startProjectInterview(node);


  }
  let pending=false;
  node.onsubmit=async event=>{
   event.preventDefault();if(pending||sequence!==seq)return;
   const [action,feature]=node.dataset.hierarchy.split('/');
   if(id&&(action==='general'||action==='project')&&host.querySelector('[data-saving-project]')){
    node.querySelector('[role=status]').textContent='A save is in progress. Try again in a moment.';return;
   }
   if(action==='archive'){
    const target=feature?items.find(item=>item.featureId===feature)?.name:p.name;
    const impact=feature?'This feature will move to Archived.':'This project and its '+items.length+' features will be archived together.';
    if(!await confirmWorkspaceAction('Archive '+target+'?',impact,feature?'Archive feature':'Archive project')||sequence!==seq)return;
   }
   const values=Object.fromEntries(new FormData(node)),status=node.querySelector('[role=status]');
   const fieldset=node.querySelector('fieldset'),draft=guidanceDrafts.get(draftKey);
   if(id&&(action==='general'||action==='project'))node.dataset.savingProject='true';
   pending=true;fieldset.disabled=true;status.textContent='Saving…';
   try{
    let endpoint=path,body={};
    if(feature){
     endpoint='features/'+feature;
     const detail=await api(endpoint);
     if(detail.projectId!==id||detail.featureId!==feature)throw Error('Feature unavailable in this Project.');
     body={version:detail.version,...values};endpoint+='/'+action;
    }else if(action==='archive'||action==='unarchive')endpoint+='/'+action;
    else if(action==='feature'){endpoint+='/features';body=values;}
    else if(action==='general'){
     body={name:values.name,description:values.description,guidance:p.guidance||{}};
    }else if(id&&action==='project'){
     body={name:p.name,description:p.description||'',guidance:collectGuidance(values,projectGuidanceFields)};
    }
    else{
     const guidance=collectGuidance(values,projectGuidanceFields);
     if(!id&&!values.description.trim())throw Error('Describe the project first.');
     body={name:values.name,description:values.description,guidance,...(!id?{workspaceId:values.workspaceId}:{})};
    }
    if(!id)body.featureSets=values.featureSets.split(/\r?\n/).map(value=>value.trim()).filter(Boolean);
    let receipt;
    if(action==='feature'||!id){
     const bytes=new TextEncoder().encode(JSON.stringify([session.login,endpoint,body]));
     receipt='create:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join('.');
     body.requestKey=sessionStorage.getItem(receipt)||crypto.randomUUID();
     sessionStorage.setItem(receipt,body.requestKey);
    }
    if(seq!==sequence)return;
    const result=await api(endpoint,body);
    if(receipt)sessionStorage.removeItem(receipt);
    if(guidanceDrafts.get(draftKey)===draft)guidanceDrafts.delete(draftKey);
    if(seq!==sequence)return;
    if(id&&(action==='general'||action==='project')){
     Object.assign(p,result);
     if(action==='general'){
      el('title').textContent=p.name;
      sidebar([p]);
     }
     status.textContent='Changes saved.';
     return;
    }
    if(action==='feature')location.hash='#feature/'+result.featureId+'/chat';
    else if(!id&&result.featureIds?.length){
     const first=result.featureIds[0];
     const focus=body.featureSets.length===1?'Plan this project as a single development plan.':
      'Start with '+body.featureSets[0]+'. Reserve the following feature sets for later: '+body.featureSets.slice(1).join(', ')+'.';
     chatDrafts.set(first,{text:body.description+'\n\n'+focus,files:[],startProject:true});
     location.hash='#feature/'+first+'/chat';
    }
    else if(!id)location.hash='#projects/'+result.projectId;
    else await route();
   }catch(error){status.textContent=error.message+' Check access and saved values. Retry unchanged input if the result is uncertain.';}
   finally{delete node.dataset.savingProject;pending=false;fieldset.disabled=false;}
  };
 }
}
// Change review shares the Feature navigation and the current user's API session.
function changeFeedback(r){
 const follow=r.handoffs?.find(h=>h.workflow==='follow-up');
 const suffix=follow?'\nPlan linked follow-up work for delivered stories '+follow.targets.join(', ')+'. Preserve delivered scope.':'';
 return 'Change '+r.id+' · '+r.ids.join(', ')+'\n'+r.proposal+suffix;
}
window.offerApprovedChanges=async function(feature,field,epic){
 if(!field||field.disabled||field.readOnly)return;
 const nav=document.querySelector('[data-feature-changes]');
 if(nav?.dataset.featureChanges!==feature||!nav.inbox)return;
 const {items}=await nav.inbox.catch(()=>({items:[]}));
 for(const change of items){
  if(change.status!=='Approved'||epic&&!change.impact?.affected?.some(s=>s.epicId===epic)&&!change.epics?.includes(epic))continue;
  const use=document.createElement('button');
  use.type='button';use.textContent='Use approved change · '+change.proposal.slice(0,72);
  use.onclick=async()=>{
   if(!nav.isConnected||field.disabled||field.readOnly)return;
   const linked=changeFeedback(change);
   if(field.value.trim()||field.maxLength>0&&field.maxLength<linked.length){
    use.textContent='Keep existing feedback or copy the proposal from Feature changes';return;
   }
   field.value=linked;
   field.dispatchEvent(new Event('input',{bubbles:true}));field.focus();
  };
  field.after(use);
 }
};
function changeButton(p){
 const button=document.createElement('button');
 button.type='button';
 button.textContent='Request Changes';
 button.setAttribute('aria-haspopup','dialog');
 el('contextResearch').before(button);
 button.dataset.featureChanges=p.id;
 button.setAttribute('aria-live','polite');
 const path='features/'+p.id+'/changes';
 const badge=result=>{
  const ready=result.items.filter(r=>r.ready).length;
  const approved=result.items.filter(r=>r.status==='Approved').length;
  button.textContent='Request Changes'+(ready?' · '+ready+' ready for review':approved?' · '+approved+' approved':'');
 };
 let refreshing=false;
 button.refreshChanges=async()=>{
  if(refreshing)return;
  refreshing=true;
  try{
   button.inbox=api(path+'?inbox=1');
   badge(await button.inbox);
  }catch{}finally{refreshing=false;}
 };
 void button.refreshChanges();
 button.onclick=async()=>{
  const modal=document.createElement('dialog');
  modal.className='changeReview';
  modal.setAttribute('aria-labelledby','featureChangesTitle');
  modal.innerHTML='<div class="historyHead"><h2 id="featureChangesTitle">Request Changes</h2><button type="button" aria-label="Close" class="changeClose">×</button></div><p role="alert"></p><main>Loading…</main>';
  document.body.append(modal);modal.showModal();
  modal.querySelector('button').onclick=()=>modal.close();
  const dismiss=()=>modal.close();
  window.addEventListener('hashchange',dismiss);
  modal.onclose=()=>{window.removeEventListener('hashchange',dismiss);modal.remove();};
  const area=modal.querySelector('main'),notice=modal.querySelector('[role=alert]');
  let result,busy=false;
  const buttonFor=(action,title,primary=false)=>'<button type="button" data-act="'+action+'" class="'+(primary?'primary':'')+'">'+title+'</button>';
  const field=(key,title,value='')=>'<label>'+title+'<textarea rows="3" name="'+key+'" maxlength="1800">'+esc(value)+'</textarea></label>';
  const join=xs=>esc(xs.join(', '));
  function summary(a){
   const counts=[[a.awaiting,'awaiting development'],[a.active,'in development'],[a.completed,'completed'],[a.prs,a.prs===1?'active PR':'active PRs'],[a.uncertain,'uncertain']];
   return '<h3>Impact assessment</h3><p>'+(a.affected.length?a.affected.length+(a.affected.length===1?' affected story':' affected stories'):'No affected stories found')+
    counts.filter(([count])=>count).map(([count,label])=>' · '+count+' '+label).join('')+'</p>'+
    '<ul>'+a.affected.map(s=>'<li>'+esc(s.title)+' · '+esc(s.status)+(s.approved?' · approved':'')+
     (s.prs.length?' · PR '+join(s.prs):'')+(s.epic?' · Epic '+esc(s.epic):'')+
     (s.requirements.length?'<br>Requirements · '+join(s.requirements):'')+(s.tasks.length?'<br>Tasks · '+join(s.tasks):'')+(s.answerRevision?'<br>Answer revision · '+esc(s.answerRevision.status):'')+'</li>').join('')+'</ul>'+
    '<p>Documents to review · '+(join(a.documents)||'No direct links found')+'</p>'+
    '<aside><strong>Recommendation</strong><br>'+esc(a.recommendation)+'</aside>'+
    '<small>Based on saved evidence. Check story matches and PR status before deciding.</small>';
  }
  function card(r){
   const a=r.latest||r.impact,open=['Awaiting decision','Deferred','Proposal'].includes(r.status);
   return '<details data-id="'+r.id+'"><summary>'+esc(r.request)+'<span class="changeStatus">'+esc(r.ready?'Ready for review':r.status)+'</span></summary>'+
    (r.evidence?'<p>'+esc(r.evidence.key.split(':')[0])+' · '+esc(r.evidence.label)+'</p>':'')+
    (r.notice?'<strong>'+esc(r.notice)+'</strong>':'')+summary(a)+
    (r.latest?'<details><summary>Assessment when deferred</summary>'+summary(r.impact)+'</details>':'')+
    (r.proposal?'<h3>Before</h3><p>'+esc(a.affected.map(s=>s.scope||s.title).join(' · ')||'Current Feature requirements')+'</p>'+
      (r.status==='Proposal'?field('proposal','After',r.proposal):'<p>After · '+esc(r.proposal)+'</p>')+
      '<ul>'+r.actions.map(action=>'<li>'+esc(action)+'</li>').join('')+'</ul>':'')+
    (open?'<div class="row">'+(r.status==='Proposal'?buttonFor('approve','Approve proposal',true):buttonFor('proceed','Proceed now',true))+
      (r.status!=='Deferred'&&a.affected.length>a.completed?buttonFor('wait','Wait and notify me'):'')+
      (p.projectId?buttonFor('convert','Create new Feature'):'')+buttonFor('edit','Edit request and scope')+buttonFor('cancel','Cancel')+'</div>':'')+
    (r.status==='Approved'?'<p>Continue in the applicable workflow. Delivery and execution permissions still apply.</p>'+handoff(r)+
     '<details><summary>Record completion</summary>'+field('outcome','Result and links to revisions or follow-up work')+buttonFor('complete','Mark completed')+'</details>':'')+
    (r.converted?'<a href="#feature/'+esc(r.converted)+'/chat">Open new Feature</a>':'')+
    '<p>'+esc(r.outcome)+'</p><details><summary>History</summary>'+r.history.map(h=>'<p>'+esc(new Date(h.at).toLocaleString())+' · '+esc(h.action)+' · '+esc(h.status)+'</p>').join('')+'</details></details>';
  }
  function handoff(r){
   const controls=[['documentation','Documentation'],['work-packages/planning','Planning'],['execution','Execution and QA']];
   const targets=(r.handoffs||[]).filter(h=>h.targets.length).map(h=>'<li>'+esc(h.workflow)+' · '+join(h.targets)+'</li>').join('');
   return (targets?'<ul>'+targets+'</ul>':'')+'<div class="row">'+controls.map(([target,label])=>'<a href="#feature/'+p.id+'/'+target+'">'+label+'</a>').join('')+
    buttonFor('copy','Copy linked proposal')+buttonFor('insert','Insert into open feedback')+'</div>';
  }
  function render(id){
   modal.querySelector('h2').textContent='Change history';
   badge(result);
   button.inbox=Promise.resolve(result);
   area.innerHTML=buttonFor('new','New request',true)+(result.items.map(card).join('')||'<p>No requests yet.</p>');
   const target=[...area.querySelectorAll('[data-id]')].find(e=>e.dataset.id===id);
   area.scrollTop=0;
   if(target){target.open=true;if(target!==area.querySelector('[data-id]'))target.scrollIntoView({block:'nearest'});}
   if(!result.items.length)edit();
  }
  function edit(r){
   const id=r?.id||crypto.randomUUID();
   modal.querySelector('h2').textContent=r?'Edit request':'Request Changes';
   area.innerHTML='<div class="changeEditor" data-id="'+id+'">'+
    '<fieldset><legend>Request type</legend><div class="changeTypes">'+
    ['Bug','Enhancement'].map(type=>'<label><input type="radio" name="requestType" value="'+type.toLowerCase()+'" '+((type==='Bug')===!!r?.defect?'checked':'')+'><span>'+type+'</span></label>').join('')+'</div></fieldset>'+
    (!r&&result.sources.length?'<label>Source<select name="source"><option value="">My request</option>'+
    result.sources.map(s=>'<option value="'+esc(s.key)+'">'+esc(s.key.split(':')[0]+' · '+s.label)+'</option>').join('')+'</select></label>':'')+
    '<label>Description<textarea name="request" maxlength="1800" rows="7" placeholder="Describe what happens now and what you’d like to change.">'+esc(r?.request||'')+'</textarea></label>'+
    (r?'<h3>Affected stories</h3>'+result.stories.map(s=>'<label><input type="checkbox" name="scope" value="'+esc(s.id)+'" '+(r.ids.includes(s.id)?'checked':'')+'> '+esc(s.title+' · '+s.id)+'</label>').join('')+
     '<label>Document IDs, separated by commas<input name="documents" value="'+esc(r.documents.join(', '))+'"></label>':'')+
    '<div class="changeFooter">'+buttonFor('back','Cancel')+buttonFor(r?'save':'submit','Assess impact',true)+'</div></div>';
   area.scrollTop=0;
   const select=area.querySelector('[name=source]');
   if(select)select.onchange=()=>{
    const s=result.sources.find(x=>x.key===select.value);
    area.querySelector('[name=request]').value=(s?.text||s?.label||'').slice(0,1800);
    area.querySelector('[name=requestType][value='+(s?.defect?'bug':'enhancement')+']').checked=true;
   };
  }
  area.onclick=async e=>{
   if(e.target.closest('a'))return modal.close();
   const action=e.target.dataset.act;
   if(!action||busy)return;
   if(!button.isConnected)return modal.close();
   notice.textContent='';
   const node=e.target.closest('[data-id]'),id=node?.dataset.id,r=result.items.find(x=>x.id===id);
   const value=key=>node.querySelector('[name='+key+']')?.value;
   const body={id,action,version:r?.version};
   busy=true;
   try{
    if(action==='new'||action==='edit')return edit(r);
    if(action==='back')return result.items.length?render(id):modal.close();
    if(action==='copy'||action==='insert'){
     const linked=changeFeedback(r);
     if(action==='copy'){await navigator.clipboard.writeText(linked);notice.textContent='Proposal copied.';return;}
     const fields=[...document.querySelectorAll('#feedback,[data-master-feedback],[data-delivery-feedback],[data-reason],[data-plan-control="planFeedback"],[data-comment]')].filter(f=>f.offsetWidth&&!f.disabled&&!f.readOnly&&f.tagName==='TEXTAREA');
     if(fields.length!==1||fields[0].value.trim()||fields[0].maxLength>0&&fields[0].maxLength<linked.length)throw Error('Open one empty feedback field or copy the proposal into your chosen revision.');
     fields[0].value=linked;fields[0].dispatchEvent(new Event('input',{bubbles:true}));modal.close();fields[0].focus();return;
    }
    if(action==='convert'){
     const name=prompt('New Feature name',r.request.slice(0,120));
     if(!name)return;
     const created=await api('projects/'+p.projectId+'/features',{requestKey:'change:'+id,name,change:{feature:p.id,id,version:r.version}});
     modal.close();location.hash='#feature/'+created.featureId+'/chat';return;
    }
    if(action==='submit'||action==='save'){
     Object.assign(body,{request:value('request'),defect:node.querySelector('[name=requestType]:checked').value==='bug'});
     if(action==='submit')body.source=value('source');
     else Object.assign(body,{action:'edit',ids:[...node.querySelectorAll('[name=scope]:checked')].map(el=>el.value),documents:value('documents')});
    }
    if(action==='approve')body.proposal=value('proposal');
    if(action==='complete')body.outcome=value('outcome');
    result=await api(path,body);
    render(result.items.find(x=>body.source&&x.source===body.source)?.id||id);
   }catch(error){notice.textContent=error.message;}finally{busy=false;}
  };
  try{result=await api(path);render(result.items.find(x=>x.ready)?.id||result.items.find(x=>x.status==='Approved')?.id);}catch(error){notice.textContent=error.message;area.textContent='';}
 };
}

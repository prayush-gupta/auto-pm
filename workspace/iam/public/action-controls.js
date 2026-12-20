'use strict';
// Presentation only: server endpoints and RLS independently enforce authority.
(()=>{
 let session=null,actions=new Set(),project='',pending=false;
 const uuid=/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
 const featureInHash=()=>location.hash.startsWith('#feature/')?location.hash.match(uuid)?.[0]:undefined;
 const operation=button=>{
  // CSV is a local download. The reporting API authorizes dashboard edits
  // per feature and the project settings endpoint checks canManage.
  // Keep the separate publication check for sending a report to Outline.
  if(button.matches('.reportStudio button[data-export],.reportStudio button[data-checkpoint],.reportStudio button[data-save-plan],.reportStudio button[data-save-mappings],.rsSettings form button'))return null;
  // Browser-local themes such as Editorial can match the Edit action prefix.
  if(button.closest('.appearance .palettes button[data-palette]'))return null;
  const id=button.id.toLowerCase(),text=button.textContent.trim().toLowerCase(),d=button.dataset;
  if(button.closest('[data-tool-setup]'))return 'integrations.manage';
  if(button.closest('#body > [data-view="Foundation"]'))return d.projectPublication!==undefined?'integrations.manage':'projects.create';
  if(d.modelLaneRecovery!==undefined||button.closest('.modelLaneControl'))return 'integrations.manage';
  // Destination controls use the hierarchy API's canEdit decision, including on parent routes.
  if(button.closest('#settings-users,[data-hierarchy],[data-parent-credentials],[data-parent-repositories],.opSettings'))return null;
  if(button.closest('#appSettingsControls'))return 'integrations.manage';
  if(id==='savesettings')return button.closest('#intakeSettingsPanel')&&!project?'projects.create':'project.configure';
  if(id==='send'&&!project)return 'projects.create';
  if(id==='prompts'||id==='railsettings')return 'integrations.manage';
  if(d.command==='answer')return 'clarification.functional.answer';
  if(['approve','reject','request_changes'].includes(d.command))return 'approval.decide';
  if(id==='stopprojectexecution'||d.projectStop!==undefined||d.command)return 'execution.control';
  // The assumption endpoint handles both individual and bulk edits.
  if(id==='approveallassumptions'||d.approveAssumption!==undefined)return 'requirements.edit';
  if(id==='generate'||d.uxGenerate!==undefined)return 'documents.generate';
  if(id==='approvefunctional'||d.uxGate!==undefined)return 'approval.decide';
  if(/approve|reject|gate|decid/.test(id)||/^(approve|reject|accept revision)/.test(text)||d.approve||d.reject)return 'approval.decide';
  if(/publish|export|push|deliver|syncdocumentation/.test(id)||/^(publish|export|push|deliver)/.test(text))return 'artifacts.publish';
  if(/setup|stagedanswers/.test(id))return 'documents.generate';
  if(/generate|resume|planall|consolidate|research/.test(id)||d.resume||d.story||/^(generate|continue|resume|plan stories|combine)/.test(text))return 'execution.functional.start';
  if(/save|submit|send|editoutline|reset|restore/.test(id)||/^(save|submit|send|edit|reset|apply changes)/.test(text))return 'requirements.edit';
  if(id==='newproject'||/^(create|start) (a )?new project/.test(text))return 'projects.create';
  return null;
 };
 function apply(){if(!session?.managed)return;
  if(!session.allowed){if(session.nativeAuthentication)return;const login=document.getElementById('login')||document.getElementById('signin');if(login){const link=document.createElement('a');link.href='/api/iam/login';link.textContent='Sign in with your organisation account';(login.closest('section')||login.parentElement).replaceChildren(link);}return;}
  const settings=document.getElementById('railSettings');if(settings)settings.hidden=!session.admin;
  document.getElementById('iamAdminLink')?.remove();
  for(const b of document.querySelectorAll('button')){
   const op=operation(b);if(!op)continue;
   const denied=!actions.has(op);
   if(denied){if(b.dataset.iamDisabled==='true')b.disabled=true;else{b.dataset.iamWasDisabled=String(b.disabled);b.dataset.iamDisabled='true';b.disabled=true;b.title='Your role does not permit this action';}}
   else if(b.dataset.iamDisabled==='true'){b.disabled=b.dataset.iamWasDisabled==='true';delete b.dataset.iamDisabled;b.removeAttribute('title');}}
  // The legacy credential form has no role in a managed deployment.
  const legacy=document.getElementById('user');if(legacy&&!legacy.dataset.iamDisabled){legacy.disabled=true;legacy.dataset.iamDisabled='true';legacy.title='Manage users at /iam/';}
 }
 async function refresh(){if(pending)return;pending=true;try{
  const response=await fetch('/api/session');if(!response.ok)return;session=await response.json();
  if(session.allowed){const p=featureInHash()||new URLSearchParams(location.search).get('project')||document.getElementById('project')?.value||'';project=p;
   const r=await fetch('/api/iam/permissions'+(p?'?project='+encodeURIComponent(p):''));actions=new Set(r.ok?(await r.json()).actions:[]);}
  apply();
 }catch{actions.clear();apply();}finally{pending=false;}}
 let queued=false;new MutationObserver(()=>{if(queued)return;queued=true;queueMicrotask(()=>{queued=false;apply();const p=featureInHash()||document.getElementById('project')?.value||'';if(p&&p!==project)void refresh();});}).observe(document.documentElement,{childList:true,subtree:true});
 document.addEventListener('click',e=>{const b=e.target.closest('button');if(b?.dataset.iamDisabled==='true'){e.preventDefault();e.stopImmediatePropagation();}},true);
 window.addEventListener('autopm-session-changed',refresh);
 window.addEventListener('hashchange',()=>{const next=featureInHash()||'';if(next!==project)void refresh();});document.addEventListener('change',e=>{if(e.target.id==='project')void refresh();});setInterval(()=>{if(!session?.nativeAuthentication||featureInHash()&&document.visibilityState==='visible')void refresh();},30000);void refresh();
})();

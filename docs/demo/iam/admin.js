'use strict';
window.AutoPMAccess={async render(host){
 host.innerHTML='<p role="status">Loading user access…</p>';
 try{const r=await fetch('/iam/panel.html',{credentials:'same-origin'});if(!r.ok)throw Error('Unable to load access controls.');const html=await r.text();if(!host.isConnected)return;host.innerHTML=html;}catch(e){
  const retry=document.createElement('button');retry.textContent='Retry';retry.onclick=()=>window.AutoPMAccess.render(host);
  host.replaceChildren(e.message,retry);return;
 }
 const $=id=>host.querySelector('[id="'+id+'"]'),drawer=$('user-drawer');
 let users=[],projects=[],session=null,currentId=null,working=false,bulkWorking=false;
 drawer.addEventListener('input',event=>{
  if(event.target.form&&event.target.type!=='search')event.target.form.dataset.dirty='true';
 });
 drawer.addEventListener('close',()=>drawer.querySelectorAll('[data-dirty]').forEach(form=>form.removeAttribute('data-dirty')));
 const resetDrawer=()=>{ $('invite').reset();$('reset-password').reset();selectedProjects.clear(); };
 const hasEdits=()=>Boolean(drawer.querySelector('form[data-dirty]')||selectedProjects.size);
 const guard=window.AutoPMDesign?.protectDrawer(drawer,resetDrawer,hasEdits);
 drawer.restoreFocus=()=>($('user-list').querySelector('[data-user-id="'+CSS.escape(currentId||'')+'"] .accessUserLink')||$('create-user')).focus();
 const historyState={all:{events:[],next:null,generation:0},user:{events:[],next:null,generation:0}};
 const selected=new Set(),selectedProjects=new Set();let projectFilter='';
 const label=value=>String(value||'').replaceAll('_',' ').replace(/^./,c=>c.toUpperCase());
 const roleNames={administrator:'Administrator',project_manager:'Project manager',contributor:'Editor',approver:'Reviewer',viewer:'Viewer',auditor:'Auditor'};
 const roleName=role=>roleNames[role]||label(role);
 const roleDescriptions={viewer:'View project content and use the report builder.',contributor:'Edit assigned project content and use the report builder. Starting work or publishing may need an extra permission.',approver:'Review work assigned to this user and use the report builder.',project_manager:'Manage project setup and access, edit plans, and use the report builder.',auditor:'Inspect project audit records and use the report builder.'};
 const roleCapabilities={viewer:[],contributor:['requirements.generate','execution.functional.start','artifacts.publish','qa.execute','development.execute'],approver:[],project_manager:['development.execute','approval.decide','audit.project.export'],auditor:[]};
 const permissions={'requirements.generate':'Generate requirements','execution.functional.start':'Start project work','artifacts.publish':'Publish documents','qa.execute':'Run quality checks','development.execute':'Run development','approval.decide':'Approve decisions','audit.project.export':'Export project activity','workflows.manage':'Manage workflows'};
 const permissionName=value=>permissions[value]||label(String(value||'').replaceAll('.',' '));
 async function api(path,body){const r=await fetch('/api/iam/'+path,{credentials:'same-origin',method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');return data;}
 function notice(message,inDrawer=false){$(inDrawer?'drawer-notice':'notice').textContent=message;}
 function projectName(id){return projects.find(p=>p.id===id)?.name||'Unavailable project';}
 function assignmentScope(a){return a.scope==='platform'?'Application':a.scope==='workspace'?'Workspace projects':projectName(a.projectId);}
 function selectable(u){return !u.protected_recovery&&u.id!==session?.userId&&u.identity_type==='human';}
 function filtered(){const q=$('user-search').value.trim().toLowerCase();return users.filter(u=>[u.login,label(u.lifecycle),...(u.assignments||[]).map(a=>roleName(a.role)+' '+assignmentScope(a))].join(' ').toLowerCase().includes(q));}
 function syncSelection(){
  const rows=filtered().filter(selectable),all=$('select-all-users'),count=rows.filter(u=>selected.has(u.id)).length;
  if(all){all.checked=rows.length>0&&count===rows.length;all.indeterminate=count>0&&count<rows.length;all.disabled=bulkWorking||!rows.length;}
  $('bulk-controls').hidden=!selected.size;$('selection-count').textContent=selected.size+' selected - '+users.filter(user=>selected.has(user.id)).map(user=>user.login).join(', ');
  for(const id of ['bulk-apply','bulk-clear','bulk-action'])$(id).disabled=bulkWorking;
 }
 function showUsers(){
  const wrap=$('user-list');wrap.replaceChildren();
  const table=document.createElement('table');table.className='accessUserTable';
  const rows=filtered(),hasSelection=rows.some(selectable);
  table.setAttribute('aria-label','Workspace users');
  const head=table.createTHead().insertRow();for(const text of ['User ID','Status','Roles','Project access']){const th=document.createElement('th');th.scope='col';th.textContent=text;head.append(th);}
  if(hasSelection){
   const selectionHead=document.createElement('th');selectionHead.scope='col';selectionHead.className='accessSelectCell';const all=document.createElement('input');all.type='checkbox';all.id='select-all-users';all.setAttribute('aria-label','Select all eligible filtered users');all.onchange=()=>{for(const u of filtered().filter(selectable))all.checked?selected.add(u.id):selected.delete(u.id);showUsers();};selectionHead.append(all);head.append(selectionHead);
  }
  const body=table.createTBody();
  for(const user of rows){
   const row=body.insertRow();row.dataset.userId=user.id;row.classList.toggle('selected',selected.has(user.id));
   const open=document.createElement('button');open.type='button';open.className='accessUserLink';open.textContent=user.login;open.onclick=()=>openUser(user.id);row.insertCell().append(open);
   const status=document.createElement('span');status.className='accessStatus';status.dataset.status=user.lifecycle;status.textContent=label(user.lifecycle);row.insertCell().append(status);
   row.insertCell().textContent=[...new Set((user.assignments||[]).map(a=>roleName(a.role)))].join(', ')||'No roles';
   row.insertCell().textContent=[...new Set((user.assignments||[]).filter(a=>a.scope!=='platform').map(assignmentScope))].join(', ')||'No project access';
   if(hasSelection){
    const cell=row.insertCell();cell.className='accessSelectCell';
    if(selectable(user)){
     const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.checked=selected.has(user.id);checkbox.disabled=bulkWorking;checkbox.setAttribute('aria-label','Select '+user.login);checkbox.onchange=()=>{checkbox.checked?selected.add(user.id):selected.delete(user.id);row.classList.toggle('selected',checkbox.checked);syncSelection();};cell.append(checkbox);
    }
   }
   row.onclick=e=>{if(!e.target.closest('button,input,label'))openUser(user.id);};
   for(const cell of row.cells)cell.dataset.label=head.cells[cell.cellIndex].textContent||"Select";
   body.append(row);
  }
  if(!rows.length){const cell=body.insertRow().insertCell();cell.colSpan=head.cells.length;cell.textContent=users.length?'No users match your search.':'No users yet. Create a user to get started.';}
  wrap.append(table);syncSelection();
 }
 async function refreshUsers(){users=await api('users');for(const id of selected)if(!users.some(u=>u.id===id&&selectable(u)))selected.delete(id);showUsers();if(currentId)drawUser();const filter=$('activity-user'),value=filter.value;filter.replaceChildren(new Option('All users',''),...users.map(u=>new Option(u.login,u.id)));filter.value=value;}
 function openDrawer(create){
  $('create-user-content').hidden=!create;$('edit-user-content').hidden=create;notice('',true);
  if(!drawer.open){if(guard)guard.open();else drawer.showModal();}drawer.scrollTop=0;
  requestAnimationFrame(()=>create?$('invite').elements.login.focus():$('close-user-drawer').focus());
 }
 function openUser(id){if(working||bulkWorking)return;currentId=id;$('grant').reset();selectedProjects.clear();$('project-search').value='';projectChoices();$('advanced-access').open=false;$('add-project-access').open=!(users.find(u=>u.id===id)?.assignments||[]).some(a=>a.scope==='project');$('reset-password').reset();$('user-history').replaceChildren();drawUser();openDrawer(false);selectUserTab('access');}
 function projectChoices(){
  const query=$('project-search').value.trim().toLowerCase(),user=users.find(u=>u.id===currentId);
  const disabled=working||!!user?.protected_recovery||currentId===session?.userId;
  const visible=projects.filter(p=>!query||p.name.toLowerCase().includes(query)).sort((a,b)=>a.name.localeCompare(b.name));
  const options=$('project-options'),chips=$('selected-projects'),scrollTop=query===projectFilter?options.scrollTop:0,focused=options.contains(document.activeElement)?document.activeElement.value:null;projectFilter=query;options.replaceChildren();chips.replaceChildren();
  for(const p of visible){const row=document.createElement('label');row.className='accessProjectOption';const check=document.createElement('input');check.type='checkbox';check.value=p.id;check.checked=selectedProjects.has(p.id);check.disabled=disabled;const name=document.createElement('span');name.textContent=p.name;row.append(check,name);check.onchange=()=>{check.checked?selectedProjects.add(p.id):selectedProjects.delete(p.id);projectChoices();};options.append(row);}
  if(focused){const next=[...options.querySelectorAll('input')].find(input=>input.value===focused);next?.focus({preventScroll:true});}options.scrollTop=scrollTop;
  if(!visible.length){const empty=document.createElement('p');empty.className='accessHelp';empty.textContent='No projects match your search.';options.append(empty);}
  for(const id of selectedProjects){const p=projects.find(p=>p.id===id);if(!p)continue;const chip=document.createElement('button');chip.type='button';chip.className='accessProjectChip';chip.textContent=p.name+' ×';chip.title=p.name;chip.disabled=disabled;chip.setAttribute('aria-label','Deselect '+p.name);chip.onclick=()=>{selectedProjects.delete(id);projectChoices();};chips.append(chip);}
  $('project-selection-count').textContent=selectedProjects.size?selectedProjects.size+' project'+(selectedProjects.size===1?'':'s')+' selected':'No projects selected';
  $('clear-project-selection').disabled=disabled||!selectedProjects.size;
  updateGrant();
 }
 function alreadyAssigned(user,id,role,capability){return user?.assignments?.some(a=>a.scope==='project'&&a.projectId===id&&a.role===role&&(!capability||(a.capabilities||[]).includes(capability)));}
 function updateGrant(){
  const role=$('project-role').value,cap=$('project-capability'),old=cap.value;
  cap.replaceChildren(new Option('Standard access only',''),...(roleCapabilities[role]||[]).map(c=>new Option(permissionName(c),c)));
  if((roleCapabilities[role]||[]).includes(old))cap.value=old;
  $('project-role-description').textContent=roleDescriptions[role]||'';
  const user=users.find(u=>u.id===currentId),remaining=[...selectedProjects].filter(id=>!alreadyAssigned(user,id,role,cap.value));
  const button=$('grant-project-access');button.textContent=selectedProjects.size&&!remaining.length?'Already assigned to selected projects':(cap.value?'Add permission':'Add '+roleName(role)+' access')+(selectedProjects.size?' to '+selectedProjects.size+' project'+(selectedProjects.size===1?'':'s'):'');
  button.disabled=working||!remaining.length||user?.protected_recovery||currentId===session?.userId;

 }
 function drawUser(){
  const user=users.find(u=>u.id===currentId);if(!user)return;
  const own=user.id===session?.userId,assignments=user.assignments||[];
  $('user-drawer-title').textContent=user.login;$('user-drawer-caption').textContent=own?'Your account':'Manage user';
  const projectIds=new Set(assignments.filter(a=>a.scope==='project').map(a=>a.projectId));
  $('user-summary').textContent=[label(user.lifecycle),assignments.some(a=>a.role==='administrator'&&a.scope==='platform')?'Administrator':user.identity_type==='human'?'User account':label(user.identity_type),projectIds.size+' project'+(projectIds.size===1?'':'s')].join(' · ');
  $('self-access-note').hidden=!own;
  $('lifecycle').elements.status.value=user.lifecycle==='active'?'active':'suspended';
  const list=$('user-assignments'),platform=$('application-assignments'),workspace=$('workspace-assignments');
  for(const el of [list,platform,workspace])el.replaceChildren();
  function removeButton(a,capability){
   const button=document.createElement('button');button.type='button';button.className='accessRemove';button.textContent='Remove';button.dataset.accessMutation='true';
   button.disabled=working||user.protected_recovery||own;
   button.setAttribute('aria-label','Remove '+(capability?permissionName(capability):roleName(a.role))+' from '+assignmentScope(a)+' for '+user.login);
   button.onclick=()=>{const subject=capability?permissionName(capability):roleName(a.role)+' access';if(!window.confirm('Remove '+subject+' from '+assignmentScope(a)+' for '+user.login+'?'))return;void perform(button,()=>api('revoke',{assignmentId:a.assignmentId,...(capability?{capability}:{})}),'Access removed.');};return button;
  }
  function assignmentRow(a){
   const card=document.createElement('article');card.className='accessRoleCard';
   const heading=document.createElement('div');heading.className='accessRoleCardHeading';const title=document.createElement('strong');title.textContent=roleName(a.role);heading.append(title,removeButton(a));card.append(heading);
   const description=document.createElement('p');description.className='accessHelp';description.textContent=a.scope==='platform'?(a.role==='administrator'?'Manages platform settings and user accounts.':'Reviews platform audit activity.'):a.scope==='workspace'?'Inherited access across this workspace. Reports use the project memberships below.':roleDescriptions[a.role]||'Project membership';card.append(description);
   if(a.capabilities?.length){const extra=document.createElement('details');extra.className='accessAssignedPermissions';const summary=document.createElement('summary');summary.textContent=a.capabilities.length+' extra permission'+(a.capabilities.length===1?'':'s');extra.append(summary);for(const c of a.capabilities){const line=document.createElement('div');line.className='accessAssignment';const text=document.createElement('span');text.textContent=permissionName(c);line.append(text,removeButton(a,c));extra.append(line);}card.append(extra);}return card;
  }
  for(const a of assignments.filter(a=>a.scope==='platform'))platform.append(assignmentRow(a));
  for(const a of assignments.filter(a=>a.scope==='workspace')){const card=assignmentRow(a);const heading=document.createElement('span');heading.className='accessScopeLabel';heading.textContent='Workspace-wide access';card.prepend(heading);workspace.append(card);}
  if(!platform.children.length&&!workspace.children.length){const empty=document.createElement('p');empty.className='accessHelp';empty.textContent='No application-wide or inherited workspace access.';platform.append(empty);}
  for(const id of projectIds){const group=document.createElement('div');group.className='accessProjectGroup';const heading=document.createElement('h4');heading.textContent=projectName(id);group.append(heading);for(const a of assignments.filter(a=>a.scope==='project'&&a.projectId===id))group.append(assignmentRow(a));list.append(group);}
  if(!projectIds.size){const empty=document.createElement('p');empty.className='accessEmpty';empty.textContent='No project memberships yet. Add a project below to enable its report builder.';list.append(empty);}
  $('project-access-count').textContent=projectIds.size+' project'+(projectIds.size===1?'':'s');
  for(const control of $('edit-user-content').querySelectorAll('input,select,button'))control.disabled=working||(user.protected_recovery&&!control.matches('[data-user-tab],#user-activity-refresh,#user-history-more'));
  if(own)for(const control of host.querySelectorAll('#grant input,#grant select,#grant button,#preset select,#preset button,#platform-role select,#platform-role button,[data-access-mutation]'))control.disabled=true;
  projectChoices();
 }
 function setWorking(value){working=value;guard?.busy(value);for(const control of drawer.querySelectorAll('input,select,button'))control.disabled=value;for(const id of ['create-user','bulk-apply'])$(id).disabled=value||bulkWorking;if(!value&&currentId)drawUser();guard?.sync();}
 async function perform(button,run,message,confirm=false){
  if(working)return;if(confirm&&!window.confirm(message.replace(/\.$/,'')+' for '+(users.find(u=>u.id===currentId)?.login||'this account')+'?'))return;
  setWorking(true);notice('Applying changes…',true);
  try{const result=await run();button.form?.removeAttribute('data-dirty');await refreshUsers();const text=typeof result==='string'?result:message;notice(text,true);notice(text);}catch(e){notice(e.message,true);}finally{setWorking(false);}
 }
 function userForm(id,route,message,{project=false,platform=false,confirm=false}={}){
  $(id).onsubmit=e=>{e.preventDefault();const form=e.target,targetId=currentId;if(!targetId)return;
   const body={...Object.fromEntries(new FormData(form)),targetId};if(!body.capability)delete body.capability;
   if(project&&!selectedProjects.size){notice('Select at least one project.',true);$('project-search').focus();return;}
   if(platform)body.scope={type:'platform'};
   void perform(form.querySelector('button'),async()=>{
    if(project){
     const chosen=projects.filter(p=>selectedProjects.has(p.id)),user=users.find(u=>u.id===targetId),failures=[];let saved=0,unchanged=0;
     for(const p of chosen){
      if(id==='grant'&&alreadyAssigned(user,p.id,body.role,body.capability)){unchanged++;selectedProjects.delete(p.id);continue;}
      try{await api(route,{...body,scope:{type:'project',projectId:p.id,workspaceId:p.workspace_id}});saved++;selectedProjects.delete(p.id);}catch(error){failures.push(p.name+': '+error.message);}
     }
     return saved+' project'+(saved===1?'':'s')+' updated'+(unchanged?' · '+unchanged+' already assigned':'')+(failures.length?'. Failed projects remain selected: '+failures.join('; '):'.');
    }
    await api(route,body);if(id==='reset-password')form.reset();
   },message,confirm);
  };
 }
 $('create-user').onclick=()=>{if(working)return;currentId=null;selectedProjects.clear();$('invite').reset();$('user-drawer-title').textContent='Create New User';$('user-drawer-caption').textContent='User access';openDrawer(true);};
 const dismiss=()=>{
  if(working)return;
  if(guard)guard.decide(guard.close);
  else if(!hasEdits()||confirm('Discard unsaved user changes?')){drawer.close();resetDrawer();}
 };
 $('close-user-drawer').onclick=dismiss;
 if(!guard)drawer.oncancel=e=>{e.preventDefault();dismiss();};
 $('invite').onsubmit=async e=>{e.preventDefault();if(working)return;const body=Object.fromEntries(new FormData(e.target));setWorking(true);notice('Creating user…',true);try{const result=await api('invite',body);$('invite').removeAttribute('data-dirty');$('invite').reset();currentId=result.id;await refreshUsers();openDrawer(false);selectUserTab('access');notice('User created. Assign project access below.',true);notice('User created.');}catch(error){notice(error.message,true);}finally{setWorking(false);}};
 $('user-search').oninput=showUsers;
 $('project-search').oninput=projectChoices;$('clear-project-selection').onclick=()=>{selectedProjects.clear();projectChoices();};$('project-role').onchange=updateGrant;$('project-capability').onchange=updateGrant;
 $('bulk-clear').onclick=()=>{selected.clear();showUsers();};
 $('bulk-apply').onclick=async()=>{
  if(bulkWorking||working||!selected.size)return;const action=$('bulk-action').value,targets=users.filter(u=>selected.has(u.id)&&selectable(u));
  const verb=action==='sessions'?'Revoke sessions for':action==='active'?'Activate':'Suspend';if(!window.confirm(verb+' '+targets.length+' selected users? '+targets.map(u=>u.login).join(', ')))return;
  bulkWorking=true;$('create-user').disabled=true;showUsers();const failures=[];let completed=0,unchanged=0;
  for(const user of targets){try{if(action!=='sessions'&&user.lifecycle===action){unchanged++;}else{await api(action==='sessions'?'revokeSessions':'lifecycle',action==='sessions'?{targetId:user.id}:{targetId:user.id,status:action});completed++;}selected.delete(user.id);}catch(error){failures.push(user.login+': '+error.message);}}
  try{await refreshUsers();}catch(error){failures.push('Could not refresh users: '+error.message);}finally{bulkWorking=false;$('create-user').disabled=false;showUsers();}
  notice(completed+' updated'+(unchanged?', '+unchanged+' already in the requested state':'')+(failures.length?'. Failed: '+failures.join('; ')+'. Failed users remain selected.':'.'));
 };
 userForm('lifecycle','lifecycle','User status updated.',{confirm:true});userForm('reset-password','password','Password reset; existing sessions revoked.');userForm('revoke-sessions','revokeSessions','Sessions and executions revoked.',{confirm:true});userForm('grant','grant','Project access saved.',{project:true});userForm('preset','preset','Responsibility applied.',{project:true});userForm('platform-role','grant','Application role updated.',{platform:true});
 function eventTitle(event){
  const titles={'users.invite':'Created user','users.password.reset':'Reset password','users.sessions.revoke':'Revoked sessions','memberships.owner_provision':'Granted owner access','memberships.grant':'Granted access','memberships.revoke':'Removed access','capabilities.grant':'Granted permission','capabilities.revoke':'Removed permission','authentication.login':'Signed in','authentication.logout':'Signed out'};
  if(event.operation==='users.lifecycle')return ({active:'Activated user',suspended:'Suspended user',deactivated:'Deactivated user'})[event.payload?.to]||'Changed account status';return titles[event.operation]||label(event.operation.replaceAll('.',' '));
 }
 function eventDetail(event){return [event.role?label(event.role):'',event.projectName||({workspace:'Workspace access',platform:'Application role'})[event.scope]||'',event.payload?.capability?permissionName(event.payload.capability):'',event.payload?.reasonCode==='IAM_DENIED'?'Not permitted':'',event.payload?.from&&event.payload?.to?label(event.payload.from)+' → '+label(event.payload.to):''].filter(Boolean).join(' · ');}
 function eventTime(at){return new Date(at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Dubai'});}
 function drawHistory(personal){
  const state=historyState[personal?'user':'all'],container=$(personal?'user-history':'access-activity');container.replaceChildren();
  if(!state.events.length){const empty=document.createElement('p');empty.className='accessEmpty';empty.textContent='No User Access activity recorded'+(personal?' for this user.':'.');container.append(empty);}
  else if(personal){for(const event of state.events){const item=document.createElement('article');item.className='accessHistoryItem';const heading=document.createElement('strong');heading.textContent=eventTitle(event)+(['allowed','succeeded'].includes(event.decision)?'':' · '+label(event.decision));const detail=document.createElement('p');detail.textContent=[event.actorName||'System',event.userName&&event.userName!==event.actorName?'User: '+event.userName:'',eventDetail(event)].filter(Boolean).join(' · ');const time=document.createElement('time');time.dateTime=event.at;time.textContent=eventTime(event.at)+' UAE';item.append(heading,detail,time);container.append(item);}}
  else{const table=document.createElement('table');table.className='accessUserTable accessActivityTable';const head=table.createTHead().insertRow();for(const name of ['Time (UAE)','Performed by','Action','Affected user','Details','Result']){const th=document.createElement('th');th.scope='col';th.textContent=name;head.append(th);}const body=table.createTBody();for(const event of state.events){const row=body.insertRow();for(const value of [eventTime(event.at),event.actorName||'System',eventTitle(event),event.userName||'—',eventDetail(event)||'—',event.decision==='allowed'?'Completed':label(event.decision)])row.insertCell().textContent=value;}container.append(table);}
  $(personal?'user-history-more':'activity-more').hidden=!state.next;
 }
 async function loadHistory(personal=false,append=false){
  const key=personal?'user':'all',state=historyState[key],generation=++state.generation,id=personal?currentId:$('activity-user').value;
  const target=personal?'user-history':'access-activity',more=$(personal?'user-history-more':'activity-more'),refresh=$(personal?'user-activity-refresh':'refresh-activity');
  const params=new URLSearchParams();if(id)params.set('user',id);if(append&&state.next)params.set('before',state.next);
  if(!append){state.events=[];state.next=null;$(target).textContent='Loading activity…';more.hidden=true;}refresh.disabled=true;more.disabled=true;
  try{const result=await api('user-activity?'+params);if(generation!==state.generation||personal&&id!==currentId)return;state.events=append?[...state.events,...result.events]:result.events;state.next=result.nextBefore;drawHistory(personal);}catch(e){if(generation===state.generation){if(!append)$(target).textContent='Unable to load activity. Use Refresh to retry.';notice(e.message,personal);}}finally{if(generation===state.generation){refresh.disabled=false;more.disabled=false;}}
 }
 function selectUserTab(tab){for(const b of host.querySelectorAll('[data-user-tab]'))b.setAttribute('aria-pressed',String(b.dataset.userTab===tab));for(const pane of host.querySelectorAll('[data-user-panel]'))pane.hidden=pane.dataset.userPanel!==tab;if(tab==='history')void loadHistory(true);}
 for(const b of host.querySelectorAll('[data-user-tab]'))b.onclick=()=>selectUserTab(b.dataset.userTab);
 $('refresh-activity').onclick=()=>openSection($('users').hidden?'activity':'users');$('activity-user').onchange=()=>loadHistory();$('activity-more').onclick=()=>loadHistory(false,true);$('user-activity-refresh').onclick=()=>loadHistory(true);$('user-history-more').onclick=()=>loadHistory(true,true);
 async function openSection(section){
  $('user-search').hidden=section!=='users';
  $('activity-user').hidden=section!=='activity';
  for(const s of host.querySelectorAll('#administration>section'))s.hidden=s.id!==section;for(const b of host.querySelectorAll('[data-section]')){b.setAttribute('aria-pressed',String(b.dataset.section===section));}try{if(section==='users')await refreshUsers();if(section==='activity')await loadHistory();notice('');}catch(e){notice(e.message);}}
 for(const b of host.querySelectorAll('[data-section]'))b.onclick=()=>openSection(b.dataset.section);
 try{session=await api('session');if(!session.allowed||!session.roles?.some(a=>a.role==='administrator'&&a.scope==='platform'))throw Error('Sign in as an administrator to manage user access.');projects=await api('features');projectChoices();$('administration').hidden=false;await openSection('users');}catch(error){
  notice(error.message);
  const retry=document.createElement('button');retry.textContent='Retry user access';retry.onclick=()=>window.AutoPMAccess.render(host);
  $('notice').append(retry);
 }
}};

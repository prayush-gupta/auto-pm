'use strict';
const byId=id=>document.getElementById(id);
const connect=byId('connect'),draft=byId('draft'),status=byId('status');
let projectId='',credential='',project,editing=null;

const errors={
 personal_project_not_available:'Project or owner credential is unavailable. Check the project ID and credential expiry.',
 local_review_changed:'The saved inputs changed. Refresh and save the current plan before approving.',
 personal_review_base_or_profile_changed:'The repository base or profile changed. Refresh before saving the revised plan.',
 local_approval_base_changed:'The saved repository base changed. Revise and review the plan again.',
 local_approval_stale:'This plan needs a current owner review before it can run.',
 outline_publication_unavailable:'Outline credentials are unavailable. The publication stays pending.',
 outline_destination_changed:'The configured Outline destination changed. Review the new destination before queuing publication.',
};

function element(tag,text,parent){
 const node=document.createElement(tag);
 if(text!==undefined)node.textContent=text;
 if(parent)parent.append(node);
 return node;
}
function action(parent,label,run){
 const button=element('button',label,parent);
 button.type='button';
 button.addEventListener('click',()=>perform(run,button));
}
async function perform(run,button){
 if(button)button.disabled=true;
 status.textContent='';
 try{await run();}
 catch(error){status.textContent=errors[error.message]||error.message.replaceAll('_',' ');}
 finally{if(button)button.disabled=false;}
}
async function request(path='',method='GET',body){
 const response=await fetch('api/projects/'+encodeURIComponent(projectId)+path,{
  method,headers:{Authorization:'Bearer '+credential,'Content-Type':'application/json'},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
 });
 const value=await response.json();
 if(!response.ok)throw Error(value.error||'Request failed');
 return value;
}
function item(list,label,value){
 element('dt',label,list);
 element('dd',value,list);
}
function edit(work){
 editing=work;
 draft.elements.title.value=work?.input.title||'';
 draft.elements.scope.value=work?.input.scope||'';
 draft.elements.checks.value=(work?.input.checks||[]).join('\n');
 draft.elements.model.value=work?.input.model||'';
 byId('draft-heading').textContent=work?'Revise plan':'New plan';
 byId('new-draft').hidden=!work;
 if(work)draft.elements.title.focus();
}
async function refresh(){
 project=await request();
 byId('project').hidden=false;
 byId('project-name').textContent=project.name;
 byId('repository').textContent=project.owner+' · '+project.repository.profile+' · '+project.repository.id+
  ' · base '+project.repository.base_sha;
 const board=byId('work');
 board.replaceChildren();
 for(const work of project.work){
  const plan=work.input,path='/work/'+work.id;
  const article=element('article',undefined,board);
  element('h3',plan.title,article);
  element('p',(work.status==='draft'?'Draft':'Locally approved')+' · revision '+work.revision,article);
  const details=element('dl',undefined,article);
  item(details,'Scope',plan.scope);
  item(details,'Repository and base',plan.repository_id+' at '+plan.base_sha);
  item(details,'Execution',plan.profile+' · '+plan.model+' · '+plan.image);
  item(details,'Requested effects','Create a local Git branch and run restricted checks');
  item(details,'Reviewed input',work.input_hash);
  element('p','Acceptance checks',article);
  const checks=element('ul',undefined,article);
  for(const check of plan.checks)element('li',check,checks);
  action(article,'Revise plan',()=>edit(work));
  if(!work.authority_current){
   if(work.status==='locally_approved')element('p','Local execution authority needs renewal.',article);
   action(article,'Approve and queue local implementation',async()=>{
    await request(path+'/approve','POST',{revision:work.revision,input_hash:work.input_hash});
    await refresh();
   });
  }
  for(const approval of work.approvals){
   const summary=element('details',undefined,article);
   summary.open=approval.revision===work.revision;
   element('summary','Review of revision '+approval.revision+' by '+approval.approved_by,summary);
   element('small','Execution authority through '+approval.valid_until,summary);
   for(const job of approval.jobs){
    const outcome=job.result?.outcome;
    element('p',job.job_type+' · '+job.state+(outcome?' · '+outcome:''),summary);
    if(job.result?.commit_sha)element('p','Commit '+job.result.commit_sha,summary);
    if(job.result?.criteria?.length)element('pre',JSON.stringify(job.result.criteria,null,2),summary);
    if(job.result?.error)element('p',job.result.error,summary);
    if(['queued','running','interrupted'].includes(job.state)){
     action(summary,'Stop',async()=>{await request('/jobs/'+job.job_id,'POST',{action:'cancel',fence:job.fencing_token});await refresh();});
    }
    if(job.state==='interrupted'&&job.attempt_number===0&&work.authority_current){
     action(summary,'Resume',async()=>{await request('/jobs/'+job.job_id,'POST',{action:'resume',fence:job.fencing_token});await refresh();});
    }
   }
   if(work.authority_current&&approval.revision===work.revision&&approval.jobs.length===1&&
      ['success','empty_diff'].includes(approval.jobs[0].result?.outcome)){
    action(summary,'Run approved acceptance checks',async()=>{
     await request(path+'/approvals/'+approval.id+'/qa','POST');await refresh();
    });
   }
   if(project.outline&&approval.revision===work.revision&&!approval.publications.length){
    const destination=project.outline;
    element('p','Optional publication to '+destination.origin+' · collection '+destination.collection,summary);
    action(summary,'Queue this plan for Outline publication',async()=>{
     await request(path+'/publication','POST',{approval:approval.id,input_hash:approval.input_hash,destination});
     await refresh();
    });
   }
   for(const publication of approval.publications){
    element('p','Outline · '+publication.status.replaceAll('_',' '),summary);
    if(publication.error)element('p',publication.error,summary);
    if(publication.receipt)element('p','Published document '+publication.receipt.document_id,summary);
    if(['pending','reconciliation_required'].includes(publication.status)){
     action(summary,publication.status==='pending'?'Attempt publication':'Check publication receipt',async()=>{
      await request('/publications/'+publication.id,'POST');await refresh();
     });
    }
   }
  }
 }
}
connect.addEventListener('submit',event=>{
 event.preventDefault();
 perform(async()=>{
  projectId=connect.elements.project.value.trim();
  credential=connect.elements.credential.value.trim();
  connect.elements.credential.value='';
  project=null;
  byId('project').hidden=true;
  edit(null);
  await refresh();
 },event.submitter);
});
draft.addEventListener('submit',event=>{
 event.preventDefault();
 perform(async()=>{
  const fields=new FormData(draft),repo=project.repository;
  const plan={title:fields.get('title'),scope:fields.get('scope'),
   checks:fields.get('checks').split('\n').map(line=>line.trim()).filter(Boolean),
   model:fields.get('model'),profile:repo.profile,repository_id:repo.id,base_sha:repo.base_sha};
  await request('/work'+(editing?'/'+editing.id:''),editing?'PUT':'POST',{plan,revision:editing?.revision??null});
  edit(null);
  await refresh();
 },event.submitter);
});
byId('refresh').addEventListener('click',event=>perform(refresh,event.currentTarget));
byId('new-draft').addEventListener('click',()=>edit(null));

let choiceDialog,checking=false;
async function checkRetries(){
 if(!project||!credential||checking||document.hidden)return;
 checking=true;
 try{
  const owner=projectId;
  const calls=await request('/model-retries');
  if(projectId!==owner)return;
  if(choiceDialog?.open){
   if(!calls.some(c=>c.id===choiceDialog.dataset.id))choiceDialog.close();
   return;
  }
  if(!calls.length)return;
  const call=calls[0],dialog=element('dialog',undefined,document.body);
  choiceDialog=dialog;dialog.dataset.id=call.id;
  const {task,workPackage,title}=call.subject||{};
  const actionName=(task||'Local job').replace(/_/g,' ');
  const target=[workPackage&&'Work package '+workPackage,title].filter(Boolean).join(' · ');
  element('h2','Retry '+(target||call.job),dialog);
  element('p',[actionName,call.model].filter(Boolean).join(' · '),dialog);
  const model=element('input',undefined,dialog);
  model.placeholder='Installed local model name';
  const input=element('textarea',undefined,dialog);
  const readInput=retryJsonEditor(input,call.input,{model:call.model,runnerBudget:call.runnerBudget});input.rows=12;
  const send=async mode=>{
   if(owner!==projectId||mode==='edit'&&!input.reportValidity())return;
   await request('/model-retries/'+call.id,'POST',{mode,model:model.value.trim(),input:mode==='edit'?readInput():''});
   dialog.close();
  };
  action(dialog,'Switch model once',()=>send('model'));
  action(dialog,'Ignore context estimate and attempt',()=>send('ignore'));
  action(dialog,'Retry with edited input',()=>send('edit'));
  action(dialog,'Cancel',()=>send('cancel'));
  dialog.oncancel=e=>{e.preventDefault();void perform(()=>send('cancel'));};
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();
 }catch{ /* The owner may have disconnected. Recheck only with the current credential. */ }
 finally{checking=false;}
}
setInterval(checkRetries,3500);

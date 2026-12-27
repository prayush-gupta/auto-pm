'use strict';
// Insert before AutoPMDesign.directory builds its navigation.
window.projectFoundationPanel=function(host,{projectId,load,save,brownfield,openSources,openChat,review,featureName=id=>id}){
 const panel=document.createElement('div');
 panel.className='projectReview';
 panel.dataset.view='Foundation';
 host.querySelector('[data-view="Project Settings"]').before(panel);
 function add(tag,text,parent=panel){
  const el=document.createElement(tag);
  el.textContent=text;
  parent.append(el);
  return el;
 }
 function button(text,fn,parent=panel){
  const el=add('button',text,parent);
  el.type='button';
  if(/^(Publish|Reconcile) /.test(text))el.dataset.projectPublication='';
  el.onclick=async()=>{
   el.disabled=true;
   try{await fn();}catch(error){add('p',error.message).role='alert';}
   finally{el.disabled=false;}
  };
 }
 const title=text=>add('h2',text);
 const line=text=>add('p',text);
 async function refresh(){
  const {state:s,history,version,discoveryDigest,brownfield:existing,migration,destination,bindingRevision,archived,analysisProgress}=await load();
  brownfield=existing??brownfield;
  panel.replaceChildren();
  const act=async(action,extra={})=>{
   if(archived)throw Error('Restore this Project before making changes.');
   const analysing=action==='discover';
   const status=analysing?line('Analysing existing repositories and indexed documents…'):null;
   if(status){
    status.role='status';
    if(projectId)sessionStorage.setItem('foundation.analysis.'+projectId,version);
   }
   try{await save({action,version,digest:discoveryDigest,...extra});}
   finally{status?.remove();}
   if(analysing&&projectId)sessionStorage.removeItem('foundation.analysis.'+projectId);
   await refresh();
  };
  const heading=add('div','');
  heading.className='reviewHeading';
  add('h2','Project Foundation',heading);
  if(s.head)add('span','Approved · v'+s.head,heading).className='reviewApproved';
  if(analysisProgress)line('Discovery · '+analysisProgress.completed+' of '+analysisProgress.total+' batches analysed. Resume to check current sources and finish the review.');
  if(s.migrationPending){
   line(migration?.action==='reconcile'?'Conflicting architecture or ownership requires reconciliation.':'Existing Project records are pending migration review.');
   for(const ref of migration?.references||[])line(featureName(ref.id)+' · '+ref.packages.length+' work packages');
   return;
  }
  function section(label){
   const box=add('details','');
   add('summary',label,box);
   return box;
  }
  function field(box,label,value='',large=false){
   const wrapper=add('label',label,box);
   wrapper.style.display='block';
   const input=add(large?'textarea':'input','',wrapper);
   input.style.width='100%';
   input.style.boxSizing='border-box';
   input.value=value;
   return input;
  }
  function preview(box,value){
   const pre=add('pre',JSON.stringify(value,null,2),box);
   pre.style.whiteSpace='pre-wrap';
   pre.style.overflowWrap='anywhere';
  }
  if(!archived&&!s.discovery&&projectId){
   if(s.projectDraft){
    const draft=s.projectDraft;
    const box=section('Review Project architecture changes');
    add('p',draft.review.command.summary,box);
    for(const change of draft.changes||[]){
     const row=add('details','',box);
     add('summary',change.kind+' · '+change.description.split('\n')[0].replace(' · unknown unknown · ',' · '),row);
     add('p',change.reason,row);
    }
    const technical=add('details','',box);
    add('summary','Review exact manifest and changes',technical);
    preview(technical,{repository:draft.repositoryId,changes:draft.changes,manifest:draft.manifest});
    button('Approve Project architecture',()=>act('approveChange',{digest:draft.digest}),box);
    button('Reject Project architecture',()=>act('rejectChange',{digest:draft.digest}),box);
   }
   function action(label,caption){
    const box=section(label);
    box.className='reviewCard';
    button(caption,()=>{box.hidden=box.open;box.open=!box.open;},heading);
    box.hidden=true;
    box.ontoggle=()=>{box.hidden=!box.open;};
    return box;
   }
   const box=action('Propose a Project architecture change','Propose a change');
   add('p','Use a stack manifest for Project '+projectId+'. Another manager must approve the proposal.',box);
   const repo=field(box,'Connected repository ID');
   const manifest=field(box,'Stack manifest (JSON)','',true);
   button('Submit for architecture review',()=>act('proposeChange',{repositoryId:repo.value.trim(),manifest:JSON.parse(manifest.value)}),box);
   if(s.head){
    const docs=action('Publish approved documentation to Outline','Publish to Outline');
    const collection=field(docs,'Outline collection ID',s.outline?.collectionId||s.outlinePending?.collectionId||'');
    collection.disabled=!!collection.value;
    if(s.outline)add('p','Published v'+s.outline.head+' at Outline revision '+s.outline.revision,docs);
    button(s.outlinePending?'Reconcile publication':'Sync approved revision',()=>act('syncDocumentation',{collectionId:collection.value.trim()}),docs);
   }
  }
  if(!s.head&&!s.discovery&&!s.drafts.length){
   if(!brownfield){
    line('Approve your first feature’s architecture to establish a shared baseline for all future features.');
    button('Open Features',()=>[...host.querySelectorAll('.directoryNav button')].find(b=>b.textContent==='Features').click());
    return;
   }
   line('Connect existing code and technical documents. Discovery reads your sources without changing them.');
   button('Connect sources',openSources);
   const interrupted=projectId&&sessionStorage.getItem('foundation.analysis.'+projectId)===version;
   if(interrupted)line('The last analysis did not return a report. Retry to read the current sources again.');
   if(!archived)button(analysisProgress?'Resume analysis':interrupted?'Retry analysis':'Analyse sources',()=>act('discover'));
   return;
  }
  if(s.discovery){
   const report=s.discovery;
   const gaps=report.findings.filter(x=>x.question);
   title(gaps.length?'Awaiting clarification':'Awaiting approval');
   for(const msg of report.limitations)line(msg);
   if(gaps.length)button('Discuss in Project Chat',()=>openChat(gaps.map(x=>x.question)));
   if(!archived)button('Analyse again',()=>act('discover'));
   if(!archived&&report.evidence?.length&&report.findings.some(f=>f.status==='Confirmed'))button('Approve confirmed findings',()=>act('approveDiscovery'));
   for(const f of report.findings){
    add('h3',f.topic+' · '+f.status);
    line([f.finding,f.question,...f.evidence].filter(Boolean).join(' · '));
    if(archived)continue;
    const input=add('textarea','');
    input.setAttribute('aria-label','Correction for '+f.topic);
    button('Save clarification',()=>act('correct',{topic:f.topic,answer:input.value}));
   }
  }
  const names=new Map();
  const pretty=value=>String(value).replace(/[_-]+/g,' ').replace(/^./,c=>c.toUpperCase());
  if(s.head){
   const drift=s.work.some(w=>w.status==='drift');
   const grid=add('div','');grid.className='reviewGrid';
   const left=add('div','',grid),right=add('div','',grid);
   const card=add('div','',left);card.className='reviewCard reviewComponents';
   const header=add('div','',card);header.className='reviewHeading';
   add('h3','Shared components',header);
   const current=c=>s.work.find(w=>w.key===c.key&&w.revision===c.revision);
   const done=s.components.filter(c=>current(c)?.status==='verified').length;
   add('small',done+' of '+s.components.length+' verified',header);
   const patterns=new Map();
   for(const c of s.components){
    const [first,...rest]=String(c.description||'').split('\n');
    const parts=first.split(' · ');
    const name=parts.length>=3?parts[0]:pretty(c.key);
    names.set(c.key,name);
    const row=add('details','',card),summary=add('summary','',row);
    const work=current(c);
    add('span',name.split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase(),summary).className='reviewIcon';
    const label=add('div','',summary);
    add('strong',name,label);
    add('small',parts.length>=3?parts.slice(2).join(' · '):first,label);
    add('span',work?pretty(work.status):'Verification pending',summary).className='reviewStatus';
    if(parts.length>=3)add('p','Technology · '+(parts[1].split(' ').filter(x=>x&&x!=='unknown').join(' ')||'Unspecified'),row);
    const records=c.decisions||[];
    const pattern=records.find(d=>d.title==='Architecture pattern');
    const raw=pattern?.choice||rest.find(x=>x.startsWith('Architecture pattern — '))?.split(' — ')[1];
    if(raw){
     try{
      const profile=JSON.parse(raw);
      for(const part of profile.components){
       if(part.scope==='components'&&!part.componentIds.includes(c.key))continue;
       if(!patterns.has(part.patternId))patterns.set(part.patternId,{keys:new Set(),scope:part.scope,reason:pattern?.rationale});
       patterns.get(part.patternId).keys.add(c.key);
      }
     }catch{add('p','Pattern details need review.',row);}
    }
    const details=[...(c.requirements||[]),...rest,...String(c.decision||'').split('\n'),work?.evidence?.reason,work?.evidence?.evidenceRevision];
    for(const text of new Set(details.filter(x=>x&&x!==pattern?.rationale&&!x.startsWith('Architecture pattern — '))))add('p',text,row);
   }
   const architecture=add('div','',right);architecture.className='reviewCard';
   add('h3','Architecture',architecture);
   if(!patterns.size)add('p','Review the decisions in each component.',architecture);
   const reasons=new Set();
   for(const [id,part] of patterns){
    add('strong',pretty(id),architecture);
    add('p',part.scope==='system'?'System-wide · '+part.keys.size+' components':[...part.keys].map(k=>names.get(k)).join(', '),architecture);
    if(part.scope==='system'&&part.keys.size>1&&patterns.size===1){
     const note=add('div','',architecture);note.className='reviewNotice';
     add('strong','Review scope',note);
     add('p','Confirm that the same requirements apply to all '+part.keys.size+' components.',note);
    }
    if(part.reason)reasons.add(part.reason);
   }
   if(reasons.size){
    const why=add('details','',architecture);
    add('summary','Decision rationale',why);
    for(const reason of reasons)add('p',reason,why);
   }
   if(drift)line('Drift detected');
   for(const w of s.work)if(!s.components.some(c=>current(c)===w))line((names.get(w.key)||pretty(w.key))+' · '+w.status+' · '+(w.evidence?.reason||w.evidence?.evidenceRevision||'Earlier revision'));
   for(const work of s.work){
    const display=names.get(work.key)||pretty(work.key);
    if(work.publication?.trackerId){
     line(display+' · OpenProject #'+work.publication.trackerId+' in destination #'+work.destination);
     if(!archived&&!work.execution)button('Check evidence for '+display,()=>act('refreshEvidence',{workId:work.id}));
     if(archived||!projectId||!s.components.some(c=>c.key===work.key&&c.revision===work.revision))continue;
     const job=work.execution;
     const box=section('Execution for '+display+(job?' / '+job.status:''));
     add('p',work.implementation,box);
     let checks;
     try{checks=JSON.parse(work.tests);}catch{}
     if(Array.isArray(checks)){
      for(const c of checks)add('p',c.id+' / '+c.type+' / '+(c.file_ref||c.command_ref||c.target_ref||c.requirementId),box);
     }else add('p','Required checks '+work.tests,box);
     if(!job||['prepared','cancelled','failed','revoked'].includes(job.status)){
      const repo=field(box,'Repository ID',work.repositories?.[0]);
      const branch=field(box,'Target branch','main');
      const base=field(box,'Exact base commit');
      const files=field(box,'Proposed files (JSON object mapping paths to complete file contents)','',true);
      button('Submit execution for review',()=>act('prepareExecution',{workId:work.id,repositoryId:repo.value.trim(),
       branch:branch.value.trim(),base:base.value.trim(),files:JSON.parse(files.value)}),box);
     }
     if(!job)continue;
     const run=(label,action)=>button(label,()=>act(action,{workId:work.id,jobId:job.id,digest:job.digest,head:job.head}),box);
     add('p','Attempt '+job.attempt+' / '+(job.phase||'review')+' / '+job.status,box);
     if(job.failure)add('p',job.failure,box);
     add('p',job.spec.repositoryId+' / '+job.spec.branch,box);
     if(job.head)add('p','Candidate commit '+job.head,box);
     for(const result of job.results){
      const scope=result.featureId?'Regression for '+featureName(result.featureId):'Implementation QA';
      add('p',scope+' passed ('+result.checks.length+' checks)',box);
     }
     const details=add('details','',box);
     add('summary','Review files, scope and evidence',details);
     details.open=job.status==='prepared';
     preview(details,{scope:job.spec,head:job.head,results:job.results});
     if(job.status==='verified'){
      const base=field(box,'Current target commit',job.head);
      button('Request revalidation',()=>act('prepareValidation',{workId:work.id,base:base.value.trim(),
       repositoryId:job.spec.repositoryId,branch:job.spec.branch}),box);
     }
     if(job.status==='prepared')run('Approve exact execution','approveExecution');
     if(job.status==='approved')run('Dispatch Project Task','dispatchWork');
     if(job.status==='tested')run('Approve tested commit (Gate 2)','approveIntegration');
     if(job.status==='accepted'){
      add('p','Integrate the approved commit through your normal repository review process before confirming.',box);
      run('Confirm integration','confirmIntegration');
     }
     if(job.status==='failed'||job.status==='running'&&job.lease.until<=Date.now())run('Retry approved execution','retryWork');
     if(['queued','running','prepared','approved','tested','accepted'].includes(job.status))run('Cancel execution','cancelWork');
     if(job.approval&&!job.revoked)run('Revoke execution approval','revokeExecution');
     button('Refresh execution status',refresh,box);
    }
    else if(!archived&&destination&&work.status==='pending'){
     button((work.publication?'Reconcile ':'Publish ')+display+' to #'+destination,()=>act('publishWork',{workId:work.id,bindingRevision}));
    }
   }
   if(drift)button('Review discrepancies',()=>openChat(s.work.filter(w=>w.status==='drift')));
  }
  for(const p of s.drafts){
   title(p.stale?'Reassessment required':s.head?'Changes proposed':'Awaiting approval');
   line(featureName(p.featureId)+' · '+p.summary);
   for(const item of p.items){
    const row=section(item.kind+' · '+item.description.split('\n')[0].replace(' · unknown unknown · ',' · '));
    add('p',item.reason,row);
   }
   button('Review architecture',()=>review(p.featureId));
  }
  if(!s.head)return;
  for(const gap of s.uncertainties||[])line(gap.topic+' · '+gap.status);
  if(s.plans?.length){
   const deps=section('Feature dependencies');deps.className='reviewCard';
   for(const plan of s.plans)add('p',featureName(plan.featureId)+' · v'+plan.revision+' · '+plan.keys.map(k=>names.get(k)||pretty(k)).join(', ')+(plan.reassess?' · Reassessment required':''),deps);
  }
  const changes=section('Change history');changes.className='reviewCard';
  for(const {event:{revision:r}} of [...history].reverse())if(r){
   let summary=r.summary||'';
   for(const [key,name] of names)summary=summary.replaceAll(key,name);
   add('p','v'+r.number+' · '+summary+' · '+(r.origin?featureName(r.origin):'Discovery')+' · '+new Date(r.approval.at).toLocaleDateString(),changes);
  }
 }
 panel.style.overflowWrap='anywhere';
 const reload=()=>refresh().catch(error=>{line(error.message);button('Retry',reload);});
 reload();
 panel.reloadFoundation=reload;
 return panel;
};

(()=>{
 'use strict';
 const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
 function destination(review,policy,button){
  if(!policy)return ()=>({});
  const choices=[{connectionId:'native',providerId:'native',label:'Native Auto-PM',status:'verified'},...policy.connections];
  const group=node('fieldset',null,'executorChoice'),select=node('select'),model=node('input'),summary=node('p');
  group.append(node('legend','Development executor'));
  select.setAttribute('aria-label','Executor for this assignment');
  model.setAttribute('aria-label','Executor model');
  model.placeholder='Enter the authorized model';
  const matches=choices.filter(c=>c.providerId===policy.provider&&c.status==='verified');
  select.add(new Option('Select a verified connection',''));
  for(const c of choices){
   const option=new Option(c.label+' · '+c.providerId.replace('executor.','')+' · '+c.status,c.connectionId);
   option.disabled=c.status!=='verified';select.add(option);
  }
  select.value=matches.length===1?matches[0].connectionId:'';
  let selection;
  function update(reset){
   const provider=choices.find(c=>c.connectionId===select.value)?.providerId;
   const editable=['executor.codex','executor.claude-code','executor.antigravity'].includes(provider);
   const required=editable&&provider!=='executor.antigravity';
   const usesDevelop=['native','executor.opencode'].includes(provider);
   const local=usesDevelop&&!policy.cloud;
   if(reset)model.value=editable&&policy.provider===provider?policy.model:usesDevelop?policy.develop||'':'';
   model.hidden=!editable;
   const strategy=policy.strategy;
   selection={provider,model:model.value.trim(),connectionId:select.value,strategy};
   if(provider==='executor.opencode'&&policy.localRuntime)selection.localRuntime=policy.localRuntime;
   const denied=selection.localRuntime?.unavailable||strategy==='blocked'||strategy==='local'&&!local||strategy==='hosted'&&local||provider==='executor.opencode'&&!local;
   button.disabled=!provider||denied||((required||provider==='executor.opencode')&&!selection.model);
   summary.textContent=!provider?'Choose a verified executor.':denied?'Blocked by execution strategy or model policy.':
    strategy+' · '+provider.replace('executor.','')+(selection.localRuntime?' / '+selection.localRuntime.runtime:'')+' · '+(selection.model||(required?'Model required':'Provider default'));
  }
  model.oninput=()=>update(false);update(true);
  const label=node('label','Executor'),modelLabel=node('label','Model');
  label.append(select);modelLabel.append(model);
  group.append(label,modelLabel,summary);
  modelLabel.hidden=model.hidden;
  select.onchange=()=>{update(true);modelLabel.hidden=model.hidden;};
  if(policy.repository?.base_sha)group.append(node('code',policy.repository.repository_id+' / '+policy.repository.base_branch+' @ '+policy.repository.base_sha));
  review.append(group);
  return ()=>({repository:policy.repository,executorSelection:selection,...(selection.provider==='native'?{}:{integrationConnectionId:selection.connectionId})});
 }
 window.renderStoryDeliveryQueue=async(p,host,{api,approve,cancel,storyId=null})=>{
  host.replaceChildren(node('p','Loading story dependencies…'));
  let data;
  try{data=await api('features/'+p.id+'/delivery-queue');}catch(error){host.replaceChildren(node('p',error.message));const retry=node('button','Retry');retry.onclick=()=>window.renderStoryDeliveryQueue(p,host,{api,approve,cancel,storyId});host.append(retry);return;}
  if(!host.isConnected)return;
  const queueVersion=data.version??p.version;
  host.replaceChildren();host.classList.add('deliveryQueue');
  // Leave all delivery gates with their existing owners. Surface the approved
  // request next to the specific implementation or PR it affects.
  const flag=(container,id)=>{
   if(document.querySelector?.('[data-feature-changes]')?.dataset.featureChanges!==p.id)return;
   pending??=api('features/'+p.id+'/changes?inbox=1').catch(()=>({items:[]}));
   const marker=node('div');container.append(marker);
   pending.then(({items})=>{
    for(const change of items.filter(c=>c.status==='Approved'&&c.ids.includes(String(id)))){
     marker.append(node('p','Approved change · '+change.proposal+' · Review scope before acting. Execution and QA gates still apply.'));
    }
   });
  };
  let pending;
  function recovery(id,detail){
   const prior=(data.attempts||[]).find(a=>(a.resumable||a.repairHead)&&String(a.story)===String(id));
   if(!prior)return {};
   if(prior.repairHead){
    detail.append(node('p','Correct independent QA findings at '+prior.repairHead+'. '+prior.qa));
    return {continueKey:prior.key,repairHead:prior.repairHead};
   }
   detail.append(node('p','Continuing stopped work from '+prior.provider+'. The selected CLI will receive the recovered working changes.'));
   return {continueKey:prior.key};
  }
  for(const attempt of data.attempts||[]){
   if(storyId!==null&&String(attempt.story)!==String(storyId))continue;
   const section=node('section'),status=node('p','Dispatch · '+attempt.state),observe=node('button','Check executor activity');
   section.append(node('h4','#'+attempt.story+' · '+attempt.provider+' '+(attempt.model||'')),node('code',attempt.branch),status,observe);
   if(attempt.qa)section.append(node('p',attempt.qa));
   observe.onclick=async()=>{
    observe.disabled=true;
    try{
     const result=await api('features/'+p.id+'/integration-run-result',{version:queueVersion,requestKey:attempt.key,statusOnly:true});
     const r=result.receipt||{};
     section.querySelector('[data-publish]')?.remove();
     section.querySelector('[data-changes]')?.remove();
     if(r.changes||r.url){
      const detail=node('details'),summary=node('summary','Review repository changes');
      detail.dataset.changes='true';detail.append(summary);
      if(r.changes)detail.append(node('pre',r.changes.split(' | ').join('\n')));
      if(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(r.url)){
       const link=node('a','Review pull request diff');link.href=r.url+'/files';link.rel='noreferrer';detail.append(link);
      }
      section.append(detail);
     }
     section.querySelector('[data-blocker]')?.remove();
     if(result.data?.status==='blocked'&&result.data.question){
      const ask=node('button','Register blocker'),detail=node('p',result.data.question);
      detail.dataset.blocker='true';detail.append(ask);section.append(detail);
      ask.onclick=async()=>{
       ask.disabled=true;
       try{
        const response=await api('features/'+p.id+'/executorblocker',{version:queueVersion,requestKey:attempt.key});
        status.textContent=response.error?.message||'Review the question in Blockers.';
       }catch(error){status.textContent=error.message;ask.disabled=false;}
      };
     }
     if(attempt.publishable&&result.state==='succeeded'&&r.commitSha&&!r.prId){
      const publish=node('button',attempt.remediation?'Publish verified correction to existing PR':'Publish verified branch and open draft PR');
      publish.dataset.publish='true';section.append(publish);
      publish.onclick=async()=>{
       publish.disabled=true;
       try{
        const outcome=await api('features/'+p.id+'/publishexecutor',{version:queueVersion,requestKey:attempt.key,head:r.commitSha});
        status.textContent=outcome.receipt?.prId?'PR #'+outcome.receipt.prId+' requires independent QA.':'Publication unconfirmed. Refresh to reconcile.';
       }catch(error){status.textContent=error.message+' Refresh to reconcile.';}
      };
     }
     status.textContent=['Executor '+result.state,result.error?.message,r.executorVersion,r.requestedModel&&'Requested '+r.requestedModel,r.branch,r.failureCategory,r.activity?.replaceAll('_',' ').replaceAll('.',' '),
      r.elapsedSeconds!==undefined?r.elapsedSeconds+' seconds':null,r.input_tokens!=null?r.input_tokens+' input tokens':null,r.output_tokens!=null?r.output_tokens+' output tokens':null,
      r.reportedCostUsd!=null?'Reported USD '+r.reportedCostUsd:null,r.commitSha,r.headSha&&r.headSha!==r.commitSha?'Current PR head '+r.headSha:null,r.prId?'PR #'+r.prId:null,
      'Delivery requires separate QA and approval.'].filter(Boolean).join(' · ');
    }catch(error){status.textContent=error.message;}finally{observe.disabled=false;}
   };
   if(attempt.cancellable){
    const stop=node('button','Revoke approval and stop executor');
    stop.onclick=async()=>{
     stop.disabled=true;
     try{
      const updated=await api('features/'+p.id+'/cancelexecutor',{version:queueVersion,requestKey:attempt.key});
      Object.assign(p,updated);await window.renderStoryDeliveryQueue(p,host,{api,approve,cancel,storyId});
     }catch(error){status.textContent=error.message+' Refresh to reconcile.';}
    };
    section.append(stop);
   }
   host.append(section);
  }
  if(data.qualifications||data.integrationReviews?.length){
   for(const assignment of data.assignments||[]){
    if(storyId!==null&&String(storyId)!==assignment.id)continue;
    const section=node('section'),review=node('button','Review '+assignment.title),detail=node('div');
    section.append(review,detail);host.append(section);
    review.onclick=async()=>{
     review.disabled=true;
     try{
      const {work,selected,contextHash}=await api('features/'+p.id+'/delivery-queue?review='+encodeURIComponent(assignment.externalId));
      detail.replaceChildren(node('h4',selected.title),node('p',selected.description));
      for(const criterion of selected.acceptance_criteria)detail.append(node('p',criterion.text));
      const button=node('button','Approve & Start This Story');
      const continued=recovery(assignment.id,detail);
      const choice=destination(detail,data.execution,button);
      button.onclick=async()=>{
       const payload=choice();
       if(!payload.integrationConnectionId){detail.append(node('p','This tracker requires a verified integration executor.'));return;}
       button.disabled=true;
       try{await approve({version:queueVersion,...payload,...continued,integrationWork:work,contextHash});}finally{button.disabled=false;}
      };
      detail.append(button);
     }catch(error){detail.replaceChildren(node('p',error.message));}finally{review.disabled=false;}
    };
   }
   const refresh=()=>window.renderStoryDeliveryQueue(p,host,{api,approve,cancel,storyId});
   const reload=node('button','Refresh');reload.onclick=refresh;
   host.append(node('h3','Pull request qualification'),reload);
   if(data.history?.length&&storyId===null){
    const panel=node('details',null,'qaReport');
    panel.append(node('summary','Feature QA history'));
    for(const row of data.history){
     const title=[row.agent,row.provider,row.model,row.strategy].filter(Boolean).join(' / ');
     const values=[row.revisions+' revisions',row.failed+' failed'];
     if(row.firstReplay!=null)values.push(Math.round(row.firstReplay*100)+'% first revision replay success');
     if(row.defects!=null)values.push(row.defects.toFixed(2)+' defects per revision');
     if(row.mergeMs!=null)values.push(Math.round(row.mergeMs/60000)+' min to verified merge');
     panel.append(node('strong',title),node('p',values.join(' / ')));
    }
    host.append(panel);
   }
   if(data.qualifications&&!data.qualifications.length)host.append(node('p','No integration executions yet.'));
   for(const item of data.qualifications||data.integrationReviews){
    if(storyId!==null&&String(storyId)!==item.id)continue;
    const section=node('section'),status=node('p',item.state);
    section.append(node('h4',item.title),status);
    flag(section,item.id);
    if(item.head)section.append(node('code','PR #'+item.prId+' '+item.head));
    if(item.report){
     const r=item.report,details=node('details',null,'qaReport'),list=node('dl');
     section.classList.add('qaDelivery');
     details.dataset.failed=String(r.recommendation==='Remediation required'||r.postMerge==='failed');
     details.append(node('summary',(r.postMerge==='failed'?'Post-merge regression failed':r.recommendation)+' / '+r.delivery));
     const line=(label,value)=>{if(value!=null)list.append(node('dt',label),node('dd',String(value)));};
     line('Tested revision',r.head);
     line('Bundle',r.bundle);
     line('Test author',r.model);
     const labels={stageOne:'Stage 1',blind:'Blind replay',coverage:'Criteria coverage',regression:'Repository tests',
      visual:'Visual QA',ci:'CI',review:'Code review',quality:'Test quality',functional:'Functional testing'};
     for(const [label,value] of Object.entries(r.checks))line(labels[label]??label,value);
     for(const c of r.coverage)line(c.id,c.verdict+' / '+(c.test_ids??[]).join(', '));
     for(const a of r.agents){
      line(a.role,[a.executor.provider,a.model,a.status,a.evidence,...a.references??[]].join(' / '));
      if(a.replay)line('Supplemental replay',[a.replay.outcome,a.replay.bundle,a.replay.evidence].join(' / '));
      if(!a.session||!a.key||r.mergedSha)continue;
      const button=node('button','Check '+a.role+' evidence'),feedback=node('p');
      feedback.setAttribute('role','status');
      button.onclick=async()=>{
       button.disabled=true;
       feedback.textContent='Checking the retained Runner receipt…';
       try{
        const proof=await api('features/'+p.id+'/delivery-queue?qaEvidence='+encodeURIComponent(a.key));
        if(proof.head!==r.head||proof.session!==a.session||proof.evidence!==a.evidence)throw Error('The receipt changed. Refresh the delivery queue.');
        feedback.textContent=[proof.status,proof.session,...proof.references].join(' / ');
       }catch(error){feedback.textContent=error.message;}
       finally{button.disabled=false;}
      };
      const entry=node('dd');entry.append(button,feedback);list.append(node('dt','Runner receipt'),entry);
     }
     for(const f of r.findings)line(f.severity+' '+f.kind+' / '+f.requirement,
      [f.file,f.line,f.explanation,f.reproduce,f.evidence,f.correction,f.confidence,f.verification,f.status].filter(Boolean).join(' / '));
     for(const issue of r.quality??[])line(issue.test,issue.reason);
     for(const gap of r.gaps??[])line(gap.requirement,'Review '+gap.scenario+' coverage');
     for(const [key,value] of Object.entries(r.evidence??{}))if(key!=='bundleHash')line(key.replaceAll('_',' '),value);
     line('Regression log',r.regression?.log_hash);
     for(const image of r.visual?.screenshots??[])line('Screenshot',image);
     for(const row of r.history)line('Superseded',row.head+' / '+(row.failedPhase??'requalified'));
     line('Merged commit',r.mergedSha);
     for(const c of r.checksAtMerge??[])line(c.name,c.conclusion||c.status);
     for(const previous of r.postHistory??[])line(previous.at,previous.status);
     line('Post-merge',r.postMerge);
     line('Follow-up',r.action);
     if(r.completed)line('Delivery','Completed');
     details.append(list);
     section.append(details);
    }
    if(item.canRecord){
     const record=node('button','Verify and record completed merge');
     record.onclick=async()=>{
      record.disabled=true;
      try{
       await api('features/'+p.id+'/merge',{version:data.version,work_package_id:item.id});
       await refresh();
      }catch(error){status.textContent=error.message;record.disabled=false;}
     };
     section.append(record);
    }
    if(item.reviewable){
     const button=node('button','Approve reviewed revision');
     button.onclick=async()=>{
      button.disabled=true;
      try{
       await api('features/'+p.id+'/gate2',{version:data.version??p.version,work_package_id:item.id,head_sha:item.head});
       await refresh();
      }catch(error){status.textContent=error.message+' Refresh before retrying.';}
     };
     section.append(button);
    }
    host.append(section);
   }
   if(data.qualifications)return;
  }
  const stories=storyId===null?data.stories:data.stories.filter(s=>String(s.id)===String(storyId)),byId=new Map(data.stories.map(s=>[s.id,s])),ready=stories.filter(s=>s.state==='ready'),next=ready[0];
  const heading=node('div',null,'deliveryQueueHeader'),refresh=node('button','Refresh');refresh.onclick=()=>window.renderStoryDeliveryQueue(p,host,{api,approve,cancel,storyId});
  heading.append(node('h3','Story Implementation Queue'),refresh);host.append(heading);
  host.append(node('p','Stories follow their approved requirement order, with prerequisites first. Grey: waiting · Amber: ready or implementing · Green: complete.'));
  const notice=node('p',null,'deliveryQueueNotice');notice.setAttribute('role','status');host.append(notice);
  if(!stories.length){notice.textContent='Publish project stories to build the implementation queue.';return;}
  const review=node('section',null,'deliveryReview'),queue=node('ol',null,'deliveryStoryList');
  const reviewNext=node('button',next?'Review Next Ready Story: #'+next.id:'No Stories Ready');reviewNext.disabled=!next;host.append(reviewNext);
  notice.textContent=ready.length+' ready · '+stories.filter(s=>s.state==='blocked').length+' waiting · '+stories.filter(s=>s.state==='in_progress').length+' implementing';
  let reviewing=null;
  async function showStory(story){
   reviewing=story.id;review.replaceChildren(node('h3','#'+story.id+' '+story.title));
   flag(review,story.id);
   for(const blocker of story.blockers)review.append(node('p',blocker));
   if(story.dependencies.length)review.append(node('p','Prerequisites: '+story.dependencies.map(id=>'#'+id+' '+(byId.get(id)?.title||'Unresolved reference')).join(', ')));
   const describe=()=>{
   if(story.requirements.length){const refs=node('p','Sources: ');for(const ref of story.requirements){const link=node(ref.url?'a':'span',typeof ref==='string'?'Approved source documentation':ref.title);if(ref.url)link.setAttribute('href',ref.url);refs.append(link,node('span',' '));}review.append(refs);}
   if(story.approvalState)review.append(node('p','Plan approval: '+story.approvalState+' · Publication: '+story.publicationState+' · Execution: '+story.state));
   if(story.dependencyState)review.append(node('p','Dependency readiness: '+story.dependencyState));
   const shared=story.sharedFoundation;
   if(shared){
    const status={ready:'Verified ready',not_ready:'Implementation pending',stale:'Stale dependency'}[shared.status]||'Readiness unavailable';
    review.append(node('p','Shared Foundation: '+status+' · Binding revision '+shared.bindingRevision+(shared.evidenceRevision?' · Evidence revision '+shared.evidenceRevision:'')));
    if(shared.reason)review.append(node('p',shared.reason));
    if(shared.status==='stale'){
     const plan=node('a','Review the saved development plan');plan.href='#feature/'+encodeURIComponent(p.id)+'/foundation/development_plan';
     review.append(plan,node('p','Review the current Project selection before regenerating the plan. Saved historical work is retained.'));
    }else if(shared.producerFeatureId){
     const producer=node('a','Open producer execution');producer.href='#feature/'+encodeURIComponent(shared.producerFeatureId)+'/execution';review.append(producer);
    }
   }
   };describe();
   if(story.state!=='ready'&&!(story.state==='in_progress'&&!story.blockers.length&&data.attempts?.some(a=>a.repairHead&&String(a.story)===String(story.id)))){review.append(node('p',story.state==='completed'?'Implementation complete.':story.state==='in_progress'?'Implementation job already submitted.':'This story will become available when its prerequisites and blockers are resolved.'));return;}
   review.append(node('p','Loading the current acceptance criteria…'));
   try{
    const item=p.content.bootstrap?.runId||p.content.foundationExecution?await api('features/'+p.id+'/execution-context?workPackageId='+encodeURIComponent(story.id)):Object.values(p.content.items||{}).find(item=>String(item.id)===story.id);
    if(reviewing!==story.id||!host.isConnected)return;
    review.replaceChildren(node('h3','#'+story.id+' '+story.title),node('p','Review the acceptance criteria before approving implementation.'));describe();
    const criteria=item?.acceptance_criteria||[];
    if(!criteria.length){review.append(node('p','Groom this story’s acceptance criteria before implementation.'));return;}
    const list=node('ul');for(const criterion of criteria)list.append(node('li',criterion.text));review.append(list);
    const rationale=node('textarea');rationale.setAttribute('aria-label','Approval rationale');rationale.placeholder='Approval rationale (optional)';review.append(rationale);
    const button=node('button','Approve & Start This Story');const continued=recovery(story.id,review);const selected=destination(review,data.execution,button);button.onclick=async()=>{button.disabled=true;await approve({version:queueVersion,...selected(),...continued,work_package_id:Number(story.id),story_revision:item.revision||item.lockVersion,rationale:rationale.value});if(button.isConnected)button.disabled=false;};review.append(button);
   }catch(error){if(reviewing===story.id)review.replaceChildren(node('h3','#'+story.id+' '+story.title),node('p',error.message));}
  }
  reviewNext.onclick=()=>showStory(next);host.append(review);if(storyId!==null){reviewNext.hidden=true;await showStory(stories[0]);}
  const graph=node('details',null,'deliveryDependencyGraph');graph.open=storyId===null;graph.append(node('summary','Story Dependency Network'),node('p','Arrows point from a prerequisite to the story it unlocks. Select a story to inspect it.'));
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),positions=new Map(),rows=new Map();
  const svgNode=(tag,attrs,text)=>{const n=document.createElementNS(ns,tag);for(const [key,value] of Object.entries(attrs))n.setAttribute(key,String(value));if(text!=null)n.textContent=text;return n;};
  const maxLevel=Math.max(...stories.map(s=>s.level));
  for(const s of stories){const row=rows.get(s.level)||0;positions.set(s.id,{x:20+s.level*255,y:25+row*94});rows.set(s.level,row+1);}
  const width=Math.max(760,(maxLevel+1)*255),height=Math.max(150,Math.max(...rows.values())*94+35);
  svg.setAttribute('viewBox','0 0 '+width+' '+height);svg.setAttribute('width',width);svg.setAttribute('height',height);svg.setAttribute('role','img');svg.setAttribute('aria-label','Story dependency network. Arrows connect prerequisites to dependent stories.');
  const defs=svgNode('defs',{}),marker=svgNode('marker',{id:'deliveryArrow-'+p.id,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:6,markerHeight:6,orient:'auto-start-reverse'});marker.append(svgNode('path',{d:'M 0 0 L 10 5 L 0 10 z',class:'deliveryArrow'}));defs.append(marker);svg.append(defs);
  for(const edge of data.edges){const a=positions.get(edge.from),b=positions.get(edge.to);if(!a||!b)continue;svg.append(svgNode('path',{d:'M '+(a.x+215)+' '+(a.y+30)+' C '+(a.x+240)+' '+(a.y+30)+', '+(b.x-25)+' '+(b.y+30)+', '+b.x+' '+(b.y+30),class:'deliveryEdge','marker-end':'url(#deliveryArrow-'+p.id+')'}));}
  for(const s of stories){const pos=positions.get(s.id),g=svgNode('g',{class:'deliveryGraphNode','data-state':s.state,tabindex:0,role:'button','aria-label':'Story '+s.id+': '+s.title});g.append(svgNode('rect',{x:pos.x,y:pos.y,width:215,height:64,rx:6}),svgNode('title',{},'#'+s.id+' '+s.title+(s.blockers.length?' — '+s.blockers.join('; '):'')),svgNode('text',{x:pos.x+10,y:pos.y+19},'#'+s.id+' · '+s.trackerStatus));
   const words=s.title.split(/\s+/),lines=[''];for(const word of words){if((lines.at(-1)+' '+word).trim().length>29&&lines.at(-1))lines.push(word);else lines[lines.length-1]=(lines.at(-1)+' '+word).trim();}lines.slice(0,2).forEach((line,i)=>g.append(svgNode('text',{x:pos.x+10,y:pos.y+37+i*15},line+(i===1&&lines.length>2?'…':''))));
   g.onclick=()=>showStory(s);g.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();showStory(s);}};svg.append(g);
  }
  const viewport=node('div',null,'deliveryGraphViewport');viewport.append(svg);graph.append(viewport);host.append(graph,node('h3','Implementation Order'));
  for(const s of stories){const li=node('li');li.dataset.state=s.state;const button=node('button','#'+s.id+' '+s.title);button.onclick=()=>showStory(s);li.append(button);if(s.blockers.length)li.append(node('p',s.blockers.join(' · ')));queue.append(li);}host.append(queue);
  const jobs=data.runnerJobs||Object.values(p.content.jobs||{}),history=node('details');history.append(node('summary','Approval & Job History'));
  for(const a of Object.values(p.content.approvals||{}).filter(a=>storyId===null||String(a.wp)===String(storyId)))history.append(node('p',a.gate+' · '+a.actor+' · Story #'+a.wp));
  for(const job of jobs.filter(job=>!job.integration).filter(job=>storyId===null||String(job.work_package_id||job.wp||job.work_package?.id||job.job?.work_package?.id||Object.values(p.content.approvals||{}).find(a=>a.id===job.gate1)?.wp)===String(storyId))){const row=node('p',job.job_id+' · '+job.state);if(job.result?.outcome==='coverage_unverified')row.append(node('span',' · Tests ran, but acceptance coverage needs review. Compare the criterion mapping with the saved test results before approval.'));if(job.statusUnavailable)row.append(node('span',' · '+job.error));if(job.preflightResumeAllowed){const resume=node('button','Resume');resume.onclick=async()=>{resume.disabled=true;try{const updated=await api('features/'+p.id+'/resumejob',{version:p.version,job_id:job.job_id});Object.assign(p,updated);await window.renderStoryDeliveryQueue(p,host,{api,approve,cancel,storyId});}catch(error){notice.textContent=error.message;resume.disabled=false;}};row.append(node('span',['MissingImage','ExecutionError'].includes(job.result?.error_type)?' · Execution did not start. Configure the QA executor and an installed digest-pinned Python image before resuming.':' · Execution did not start. Correct model, repository or authority setup before resuming.'),resume);}if(['queued','running','paused','interrupted'].includes(job.state)){const button=node('button','Cancel');button.onclick=()=>cancel(job.job_id);row.append(button);}history.append(row);}host.append(history);
 };
})();

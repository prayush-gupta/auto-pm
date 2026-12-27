(function(global){
 'use strict';
 const node=(tag,text,attrs={})=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value);return el;};
 const button=(text,fn)=>{const el=node('button',text,{type:'button'});el.onclick=fn;return el;};
 const latest=q=>[...(q.answers||[])].sort((a,b)=>a.version-b.version).at(-1);
 const questionsFor=(data,id)=>(data.questions||[]).filter(q=>(q.stories||[]).some(s=>String(s.story_id)===String(id))||String(q.scope?.story_id)===String(id));
 const taskQuestionsFor=(data,task)=>(data.questions||[]).filter(q=>
  String(q.scope?.task_id)===String(task.id)||(q.stories||[]).some(s=>String(s.story_id)===String(task.id))||
  (q.origins||[]).some(o=>String(o.original?.story_id)===String(task.parent)&&o.original?.task_key&&o.original.task_key===task.taskKey)||
  String(q.scope?.story_id)===String(task.parent)&&q.scope?.task_key&&q.scope.task_key===task.taskKey);
 const resumeOperation=(story,data)=>{
  if(story.type==='Task'){
   if(story.retry&&!story.active){const action=story.retry,id=global.crypto.randomUUID();return {path:'live-desk/'+(action.failed_command_id?'retry-application':'commands'),body:action.failed_command_id?{id,failed_command_id:action.failed_command_id}:{id,action_id:action.action_id,expected_revision:action.expected_revision,kind:'retry',response:'Retry the failed task using its saved continuation.'}};}
   if(!story.active&&(story.status==='Failed'||story.groomingFailure?.reference&&story.status==='Needs Clarification'&&!taskQuestionsFor(data,story).some(q=>!['dismissed','superseded','published'].includes(q.state))))return {path:'grooming-retry',body:{story_id:Number(story.id),lock_version:Number(story.revision),failure_reference:story.groomingFailure?.reference}};
   const own=questionsFor(data,story.id).length>0;return {path:'blockers/evaluate',body:{story_id:Number(own||!story.parent?story.id:story.parent)}};
  }
  const questions=questionsFor(data,story.id).filter(q=>!['dismissed','superseded'].includes(q.state));
  if(story.status==='Failed'||story.groomingFailure?.reference&&story.status==='Needs Clarification'&&!questions.length)return {path:'grooming-retry',body:{story_id:Number(story.id),lock_version:Number(story.revision),failure_reference:story.groomingFailure?.reference}};
  return {path:'blockers/evaluate',body:{story_id:Number(story.id)}};
 };
 const resumeOutcome=({story,result,error})=>{
  if(error)return 'attention';
  if(result?.queued)return 'queued';
  if(result?.active)return 'active';
  if(result?.status==='Failed')return 'attention';
  if(['Idea','Clarified'].includes(result?.status))return 'available';
  if(result?.status==='Grooming')return 'running';
  if(result?.status==='Needs Clarification')return 'blocked';
  return result?.status?'unchanged':'attention';
 };
 const resumeMessage=(story,result)=>result.status==='Failed'&&!result.queued?(story.type==='Task'?'Task #':'Story #')+story.id+' remains Failed. No retry was queued. '+'Review its failure details and next action below.':result.queued?(story.type==='Task'?'Task continuation queued for #':'Grooming queued for story #')+story.id+'. Use Refresh status to follow its progress.':['Idea','Clarified'].includes(result.status)?(story.type==='Task'?'Task #':'Story #')+story.id+' is available for grooming. Use Refresh status to follow its progress.':result.status==='Grooming'?(story.type==='Task'?'Task #':'Story #')+story.id+' is already being groomed.':result.status==='Needs Clarification'?(story.type==='Task'?'Task #':'Story #')+story.id+' still needs clarification. Review its questions and the issue shown below.':(story.type==='Task'?'Task #':'Story #')+story.id+' is '+(result.status||'unchanged')+'. Review its next action below.';
 const recoverySummary=errors=>[...new Set(errors.map(row=>row.error))].map(error=>{const rows=errors.filter(row=>row.error===error),stories=[...new Set(rows.flatMap(row=>row.story_ids||[row.story_id]).filter(Boolean))];return error+' ('+rows.length+' affected operations'+(stories.length?'; stories '+stories.map(id=>'#'+id).join(', '):'')+').';}).join(' ');
 const pendingStories=(snapshot,delivery={stories:[]},management={tasks:[]})=>{
  if(!Array.isArray(snapshot?.items))throw Error('The current project story inventory is unavailable. Refresh and try again.');
  if(!Array.isArray(delivery?.stories))throw Error('The current project delivery inventory is unavailable. Refresh and try again.');
  const records=snapshot.items.map(story=>({...story}));
  for(const story of delivery.stories){const record=records.find(row=>String(row.id)===String(story.id));if(record){record.groomingFailure=story.groomingFailure;record.revision??=story.revision;}else records.push({...story,type:'User Story',status:story.trackerStatus||'Status unavailable'});}
  if(!Array.isArray(management?.tasks))throw Error('The current task inventory is unavailable. Refresh and try again.');
  for(const task of management.tasks){const index=records.findIndex(row=>String(row.id)===String(task.id));if(index>=0)records.splice(index,1);records.push({...task,type:'Task'});}
  const seen=new Set();
  return records.filter(story=>{
   const id=Number(story.id);
   if(!Number.isSafeInteger(id)||id<1||seen.has(id)||!/^(user story|story|task)$/i.test(story.type))return false;
   seen.add(id);return true;
  }).sort((a,b)=>Number(a.id)-Number(b.id));
 };
 function describe(story,data){
  if(story.type==='Task'){
   if(story.active)return {kind:'waiting',label:story.status,next:'Execution in progress',reason:'This task or its parent story has queued or running work.',after:'Follow the current run. Another attempt cannot be submitted while it is active.'};
   if(story.status==='Needs Clarification')return {kind:'attention',label:story.status,next:'Resolve task clarification',reason:(story.blockers||[]).join('\n')||'OpenProject records this task as needing clarification. Review its task scope and parent story questions below.',after:'Review and approve the relevant answers, then apply recorded answers and recheck this task.'};
   if(story.failure||story.status==='Failed')return {kind:'attention',label:story.status,next:'Review task failure',reason:story.failure||'Review the recorded task activity.',after:story.retry?'Retry the saved failed operation after resolving its error.':'Review the parent story execution and the task record to identify the failed operation.'};
   return {kind:'waiting',label:story.status,next:'Awaiting implementation',reason:'This task is '+story.status+' and belongs to story #'+story.parent+'.',after:'Implementation follows the parent story approval, dependencies and execution controls.'};
  }
  // OpenProject status is the only story workflow authority. Older failures are history.
  const questions=questionsFor(data,story.id),open=questions.filter(q=>!['published','dismissed','superseded'].includes(q.state));
  if(['Idea','Clarified'].includes(story.status))return {kind:'waiting',label:story.status,next:'Available for grooming',reason:'OpenProject places this story in '+story.status+'. It is available for the scheduled grooming pass.',after:'Grooming moves it to Groomed when complete, Needs Clarification for unanswered questions, or Failed for technical errors.'};
  if(story.status==='Grooming')return {kind:'waiting',label:'Grooming',next:'Inspect the latest grooming output',reason:'OpenProject records this story as Grooming.',after:'The result will be recorded in OpenProject as Groomed, Needs Clarification or Failed.'};
  if(story.status==='Groomed')return {kind:'ready',label:'Groomed',next:'Review story delivery',reason:'OpenProject records this story as groomed.',after:'Review the delivery requirements and authorization before implementation starts.'};
  if(story.status==='Failed')return {kind:'attention',label:'Failed',next:'Resolve the grooming execution issue',reason:story.groomingFailure?.reason||'Grooming encountered a technical failure. Review the story activity in OpenProject.',after:story.groomingFailure?.next||'Resolve the error, then use Resume Story to try again.'};
  if(story.status!=='Needs Clarification')return {kind:'other',label:story.status||'Status unavailable',next:'Review the OpenProject story',reason:'The current OpenProject status determines the next handoff.',after:'Move the story to Idea or Clarified in OpenProject when it is ready for grooming.'};
  if(story.groomingFailure)return {kind:'attention',label:'Grooming failed',next:'Resolve the grooming execution issue',reason:story.groomingFailure.reason,after:story.groomingFailure.next||'Refresh the failure details or inspect this story in OpenProject.'};
  if(open.some(q=>latest(q)?.state==='proposed'))return {kind:'attention',label:'Answer ready to review',next:'Review and approve the proposed answers',reason:'Draft answers are saved, but have not been approved.',after:'Complete approved answers are published, then story readiness is checked.'};
  if(open.some(q=>latest(q)?.state==='approved'))return {kind:'waiting',label:'Waiting for publication',next:'Check answer publication',reason:'An answer is approved, but the question is not yet published.',after:'Once publication is verified, the remaining story requirements are checked.'};
  if(open.length)return {kind:'attention',label:'Needs an answer',next:'Answer the questions below',reason:open.length+' unresolved question'+(open.length===1?' is':'s are')+' linked to this story.',after:'Save a draft, review its exact version and approve it. Complete answers can then be published.'};
  return {kind:'attention',label:'Needs Clarification',next:'Review the grooming result in OpenProject',reason:'The story needs clarification before another grooming pass.',after:'Review the saved grooming result and answer any remaining questions, then use Resume Story to continue.'};
 }
 async function render(project,host,{api,live=false,markdown,userKey,projectTools=true,features=[]}={}){
  const root=node('section',null,{class:'storyExecution','aria-label':'Story decisions and recovery'});host.replaceChildren(root);
  const base='features/'+project.id+'/',conversations=new Map();let splitState={operations:[],contextLimits:[],references:[]};let data={questions:[],stories:[],publications:[]},stories=[],selected=location.hash.split('/')[4]||null,query='',filter='all',busy=false,detailGeneration=0;
  const heading=node('header',null,{class:'storyExecutionHeader'}),title=node('div');title.append(node('h2','Stories, tasks & actions'),node('p','Select a story or task to review its status, blockers and next action.'));
  const notice=node('p','Loading story status…',{role:'status',class:'storyNotice'}),refresh=button('Refresh status',()=>load());
  const recheck=button('Resume All',()=>resumeAllStories()),headerActions=node('div',null,{class:'storyHeaderActions'});
  recheck.title='Resume all listed stories and tasks by checking recorded answers or retrying saved failures. Active work continues and completed work stays unchanged.';
  let inbox=false,delivery=[];
  const toggle=button('Question inbox',()=>{
   inbox=!inbox;title.querySelector('h2').textContent=inbox?'Question inbox':'Stories, tasks & actions';
   title.querySelector('p').textContent=inbox?'Review decisions and the work waiting on them.':'Select a story or task to review its status, blockers and next action.';
   toggle.textContent=inbox?'Stories & tasks':'Question inbox';
   layout.hidden=inbox;inboxHost.hidden=!inbox;
   if(inbox)showInbox();else {inboxHost.replaceChildren();drawDetail();}
  });
  const inboxHost=node('section',null,{class:'planningSupport',hidden:''});
  function showInbox(){
   detail.replaceChildren();
   const scope=node('div',null,{class:'storyHeaderActions'}),mount=node('section');
   inboxHost.replaceChildren(scope,mount);
   const records=features.some(f=>f.id===project.id)?features:[project];
   const parent=node('select',null,{'aria-label':'Project'}),feature=node('select',null,{'aria-label':'Feature'});
   for(const [id,name] of new Map(records.map(f=>[f.projectId||'',f.projectName||'Unassigned'])))parent.add(new Option(name,id));
   parent.value=records.find(f=>f.id===project.id)?.projectId||'';
   function options(){
    feature.replaceChildren(new Option('Choose Feature',''));
    for(const f of records.filter(f=>(f.projectId||'')===parent.value))feature.add(new Option(f.name,f.id));
    feature.value=project.id;
    mount.hidden=feature.value!==project.id;
   }
   parent.onchange=options;options();
   feature.onchange=()=>{
    mount.hidden=feature.value!==project.id;
    if(feature.value&&mount.hidden)location.hash='#feature/'+encodeURIComponent(feature.value)+'/work-packages/questions';
   };
   scope.append(node('span','Project'),parent,node('span','Feature'),feature);
   global.planningSupportUI.decisions(project,mount,{api,embedded:true,initial:data,delivery,tasks:stories.filter(s=>s.type==='Task'),onChange:()=>load(false)});
  }
  headerActions.append(toggle,recheck,refresh);heading.append(title,headerActions);root.append(heading,notice);
  const readinessResults=node('details',null,{class:'storyReadinessResults',hidden:''});root.append(readinessResults);
  const layout=node('div',null,{class:'storyWorkspace'}),queue=node('aside',null,{class:'storyQueue','aria-label':'Stories and tasks'}),detail=node('div',null,{class:'storyDetail'}),queueHead=node('div',null,{class:'storyQueueHead'});
  const search=node('input',null,{type:'search',placeholder:'Find a story or task by ID or title','aria-label':'Find a story or task'}),filters=node('select',null,{'aria-label':'Filter work items'});
  for(const [value,label] of [['all','All stories & tasks'],['stories','User stories'],['tasks','Tasks'],['attention','Needs your action'],['waiting','Waiting on the system'],['ready','Groomed']])filters.append(node('option',label,{value}));
  const list=node('div',null,{class:'storyList'});queueHead.append(search,filters);queue.append(queueHead,list);layout.append(queue,detail);root.append(layout,inboxHost);
  const operations=node('details',null,{class:'storyOperations'}),opsHost=node('div');operations.append(node('summary','Project delivery and execution output'),node('p','Implementation approvals, dependency checks and live output are available here.'),opsHost);if(projectTools)root.append(operations);
  let liveStarted=false;operations.ontoggle=()=>{if(!operations.open||liveStarted)return;liveStarted=true;if(live&&global.renderLiveExecutionDesk)global.renderLiveExecutionDesk(project,opsHost,{markdown,userKey});else if(global.renderLiveDeliveryControls)global.renderLiveDeliveryControls(project,opsHost);};
  search.oninput=()=>{query=search.value;drawList();};filters.onchange=()=>{filter=filters.value;drawList();};
  function choose(id){if(detail.querySelector('textarea:focus')&&!confirm('Switch stories? Keep any unsaved answer before leaving.'))return;selected=id;drawList();drawDetail();}
  function drawList(){
   const rows=stories.filter(s=>(filter==='all'||filter==='tasks'&&s.type==='Task'||filter==='stories'&&s.type!=='Task'||describe(s,data).kind===filter)&&(s.id+' '+s.title+' '+s.status).toLowerCase().includes(query.toLowerCase()));list.replaceChildren();
   for(const story of rows){const state=describe(story,data),item=button('',()=>choose(story.id));item.className='storyListItem';item.dataset.kind=state.kind;item.setAttribute('aria-pressed',String(selected===story.id));item.append(node('span',(story.type==='Task'?'Task ':'Story ')+'#'+story.id+' · '+state.label,{class:'storyListState'}),node('strong',story.title),node('small',state.next));list.append(item);}
   if(!rows.length)list.append(node('p','No stories or tasks match this view.'));
  }
  async function load(redraw=true){
   if(busy)return;busy=true;refresh.disabled=true;recheck.disabled=true;
   try{const results=await Promise.allSettled([api(base+'snapshots'),api(base+'blockers'),api(base+'delivery-queue'),api(base+'story-splits'),api(base+'management-tasks')]);if(!root.isConnected)return;
    if(results[1].status==='rejected')throw results[1].reason;data=results[1].value;if(results[3]?.status==='fulfilled')splitState=results[3].value;
    const snapshot=results[0].status==='fulfilled'?results[0].value:null,ids=new Set([...(data.stories||[]).map(s=>String(s.story_id)),...(data.questions||[]).flatMap(q=>(q.stories||[]).map(s=>String(s.story_id)))]);
    delivery=results[2].status==='fulfilled'?results[2].value.stories||[]:[];
    const records=(snapshot?.items||[]).filter(s=>/^(user story|story)$/i.test(s.type));stories=records.map(s=>({...s,id:String(s.id)}));for(const s of delivery)if(!stories.some(row=>row.id===String(s.id)))stories.push({...s,id:String(s.id),status:s.trackerStatus||'Status unavailable'});for(const id of ids)if(!stories.some(s=>s.id===id))stories.push({id,title:'Story #'+id,status:'Status unavailable'});
    if(results[4].status==='fulfilled')for(const task of results[4].value.tasks||[]){stories=stories.filter(row=>row.id!==String(task.id));stories.push({...task,type:'Task',id:String(task.id)});}
    for(const story of stories){
     const current=delivery.find(s=>String(s.id)===story.id);
     if(current?.groomingFailure)story.groomingFailure=current.groomingFailure;
     if(!current&&story.type!=='Task'&&story.status)delivery.push({id:story.id,trackerStatus:story.status});
    }
    stories.sort((a,b)=>({attention:0,waiting:1,ready:2,other:3}[describe(a,data).kind]-{attention:0,waiting:1,ready:2,other:3}[describe(b,data).kind])||Number(a.id)-Number(b.id));
    if(!stories.some(s=>s.id===selected))selected=stories[0]?.id;
    notice.textContent=(results[0].status==='rejected'?'Tracker snapshot unavailable. Showing linked stories; refresh to retry. ':stories.filter(s=>s.type!=='Task').length+' stories and '+stories.filter(s=>s.type==='Task').length+' tasks. ')+stories.filter(s=>describe(s,data).kind==='attention').length+' need your action. Status is based on saved records; refresh after actions.';
    if(results[4].status==='rejected')notice.textContent+=' Task status could not be loaded: '+results[4].reason.message;
    if(inbox){if(redraw)showInbox();return true;}
    drawList();if(redraw)drawDetail();else {const current=stories.find(s=>s.id===selected),next=detail.querySelector('.storyNext');if(current&&next)next.replaceWith(nextPanel(current));}return true;
   }catch(error){notice.textContent='Story status could not be loaded: '+error.message;return false;}
   finally{busy=false;refresh.disabled=false;recheck.disabled=false;}
  }
  async function resumeAllStories(){
   if(busy)return;busy=true;const controls=[...root.querySelectorAll('button')].map(button=>({button,disabled:button.disabled}));controls.forEach(({button})=>button.disabled=true);readinessResults.hidden=true;
   const results=[];let failure;
   try{
    notice.textContent='Loading all pending project stories…';
    const [snapshot,delivery,currentData,management]=await Promise.all([api(base+'snapshots'),api(base+'delivery-queue'),api(base+'blockers'),api(base+'management-tasks')]);
    const pending=pendingStories(snapshot,delivery,management);
    for(const [index,story] of pending.entries()){
     if(!root.isConnected)return;
     notice.textContent='Resuming '+(index+1)+' of '+pending.length+' · '+(story.type==='Task'?'Task':'Story')+' #'+story.id+'…';
     try{if(story.type==='Task'&&story.active){results.push({story,result:{status:story.status,active:true}});continue;}const result=await submitResume(story,currentData);results.push({story,result});}
     catch(error){results.push({story,error:error.message});}
    }
   }catch(error){failure=error.message;}
   finally{busy=false;controls.forEach(({button,disabled})=>{if(button.isConnected)button.disabled=disabled;});}
   if(!root.isConnected)return;
   if(failure){notice.textContent='Resume All could not start: '+failure;return;}
   const refreshed=await load();
   const count=kind=>results.filter(row=>resumeOutcome(row)===kind).length;
   notice.textContent=results.length?'Resume processed '+results.length+' stories and tasks. '+count('available')+' available for grooming; '+count('running')+' already grooming; '+count('blocked')+' still need clarification; '+count('attention')+' need attention; '+count('queued')+' retries queued; '+count('active')+' already active; '+count('unchanged')+' unchanged.':'No work items need resuming.';
   if(!refreshed)notice.textContent+=' The story list could not refresh. Use Refresh status to retry.';
   readinessResults.replaceChildren(node('summary','Resume results'));
   const list=node('ul');for(const {story,result,error} of results)list.append(node('li',(story.type==='Task'?'Task':'Story')+' #'+story.id+' · '+(error?'Needs attention: '+error:resumeMessage(story,result))));readinessResults.append(list);readinessResults.hidden=!results.length;
  }
  async function perform(action,body,success){if(busy)return;busy=true;const controls=[...root.querySelectorAll('button')].map(button=>({button,disabled:button.disabled}));controls.forEach(({button})=>button.disabled=true);notice.textContent='Recording your request…';try{const result=await api(base+'blockers/'+action,body);busy=false;await load();const recovery=result.recovery||(action==='recover'?result:null),errors=recovery?[...(recovery.stories||[]),...(recovery.batches||[]),...(recovery.publications||[])].filter(r=>r.error):[];notice.textContent=success+(errors.length?' '+recoverySummary(errors):'');if(errors.length){const details=node('details',null,{class:'storyRecords'}),list=node('ul');details.append(node('summary','Recovery issues ('+errors.length+')'));for(const row of errors)list.append(node('li',(row.story_ids?.length?'Stories '+row.story_ids.map(id=>'#'+id).join(', '):row.story_id?'Story #'+row.story_id:row.id?'Operation '+row.id:'Operation')+': '+row.error));details.append(list);detail.append(details);}}catch(error){notice.textContent=error.message;}finally{busy=false;controls.forEach(({button,disabled})=>{if(button.isConnected)button.disabled=disabled;});}}
  async function submitResume(story,currentData){
   const operation=resumeOperation(story,currentData);
   if(operation.path.startsWith('live-desk/')){
    const own=questionsFor(currentData,story.id).length>0;
    await api(base+'blockers/evaluate',{story_id:Number(own||!story.parent?story.id:story.parent)});
    const result=await api(base+operation.path,operation.body);return {...result,queued:true};
   }
   return api(base+operation.path,operation.body);
  }
  async function resumeStory(story){
   if(busy)return;busy=true;root.querySelectorAll('button').forEach(button=>button.disabled=true);const label=(story.type==='Task'?'Task':'Story')+' #'+story.id;notice.textContent='Resuming '+label+'…';
   let result,error;
   try{result=await submitResume(story,data);}
   catch(failure){error=failure.message;}
   finally{busy=false;root.querySelectorAll('button').forEach(button=>button.disabled=false);}
   if(!root.isConnected)return;
   await load();notice.textContent=error?label+' could not resume: '+error:resumeMessage(story,result);
  }
  function nextPanel(story){
   const state=describe(story,data);
   const next=node('section',null,{class:'storyNext','data-kind':state.kind}),actions=node('div',null,{class:'storyActions'});next.append(node('h4',state.next),node('p',state.reason),node('p','What happens next: '+state.after));
   const resume=button('Resume Story',()=>resumeStory(story));resume.className='primary';resume.setAttribute('data-resume-story',String(story.id));actions.append(resume);next.append(actions);return next;
  }
  async function previewSplit(story,stories){
   notice.textContent='Preparing a bounded split proposal. No tracker changes have been authorized.';
   try{const limit=(splitState.contextLimits||[]).find(r=>String(r.storyId)===String(story.id));if(!limit)throw Error('A retained post-synthesis context-limit result is required.');
    const result=await api(base+'story-splits/preview',{storyId:Number(story.id),packetId:limit.packetId,requestKey:crypto.randomUUID(),...(stories?{stories}:{})});
    splitState.operations=[result,...splitState.operations];drawDetail();notice.textContent='Review the replacement scopes and exact dependency edits before confirmation.';
   }catch(error){notice.textContent=error.message;}
  }
  function drawSplit(story){
   const limit=(splitState.contextLimits||[]).find(r=>String(r.storyId)===String(story.id)),operation=(splitState.operations||[]).find(r=>String(r.proposal.original.id)===String(story.id));
   const references=(splitState.references||[]).find(r=>String(r.manifest?.storyId)===String(story.id));
   if(references){const status=references.deliveries||{};detail.append(node('p','Source references: story comment '+(status.comment?.verified?'verified':'pending')+'; Outline archive '+(status.archive?.verified?'verified':'pending')+'. Reference delivery does not repeat grooming.'+(status.comment?.error?' Comment delivery: '+status.comment.error:'')+(status.archive?.error?' Archive delivery: '+status.archive.error:'')));}
   if(!limit&&!operation)return;
   const panel=node('section',null,{class:'storyNext','aria-label':'Story split review'});panel.append(node('h4','Review story split'));
   if(limit)panel.append(node('p',limit.reason));
   panel.append(button('Review story split',()=>previewSplit(story)));
   if(operation){
    const p=operation.proposal;panel.append(node('p','Proposal '+operation.id+' · revision '+p.revision+' · '+operation.phase),node('p','Reviewed original #'+p.original.id+' at revision '+p.original.revision+'. It will remain visible with status '+(p.disposition?.name||'unavailable')+' and links to its replacements. Its implementation will not be marked delivered.'));
    const list=node('ol');for(const s of p.stories){const item=node('li');item.append(node('strong',s.title),node('p','Included: '+s.scope.join('; ')),node('p','Excluded: '+s.exclusions.join('; ')),node('p','Verification: '+s.verificationCondition),node('p','Covered obligations: '+s.factIds.join(', ')),node('p','Shared constraints: '+(s.sharedFactIds||[]).join(', ')));const evidence=node('details');evidence.append(node('summary','Applicable evidence and recorded decisions'));for(const fact of s.evidence||[])evidence.append(node('p',fact.id+': '+fact.text));item.append(evidence);list.append(item);}panel.append(list);
    const name=id=>p.stories.find(s=>s.localId===id)?.title+' ['+id+']';
    const edits=node('ul');for(const edge of p.changes.add)edits.append(node('li','Add '+(edge.type||'blocks')+(edge.delay===undefined?'':' (delay '+edge.delay+')')+': '+(typeof edge.from==='number'?'#'+edge.from:name(edge.from))+' → '+(typeof edge.to==='number'?'#'+edge.to:name(edge.to))));for(const edge of p.changes.remove)edits.append(node('li','Remove relation #'+edge.id+' ('+(p.relationSnapshot.find(r=>r.id===edge.id)?.type||'execution')+'): #'+edge.from+' → #'+edge.to+' after replacement relations verify.'));panel.append(node('h5','Exact dependency edits'),edits,node('p','Unrelated relations are preserved. Replacements run in order; former downstream stories wait on the last replacement. Applying this proposal does not launch jobs.'));
    for(const patch of p.authority?.prepared?.metadataChanges||[])panel.append(node('p','Update managed dependency metadata on #'+patch.trackerId+' to revision '+patch.revision+'. Its delivery scope is preserved.'));
    for(const limitation of p.limitations||[])panel.append(node('p',limitation));if(operation.error)panel.append(node('p','Recoverable application issue: '+operation.error));
    const decide=async confirm=>{try{const result=await api(base+'story-splits/decide',{id:operation.id,proposalHash:p.hash,confirm});splitState.operations=splitState.operations.map(r=>r.id===result.id?result:r);drawDetail();notice.textContent=confirm?'Confirmed this exact proposal. Application status will appear after Refresh status.':'Proposal rejected. No tracker changes were authorized.';}catch(error){notice.textContent=error.message;}};
    if(operation.phase==='proposed'){
     const confirmButton=button('Confirm these exact replacements and dependency edits',()=>decide(true));confirmButton.disabled=!!p.limitations?.length;panel.append(confirmButton,button('Reject proposal',()=>decide(false)));
     const editor=node('textarea',null,{'aria-label':'Edit replacement scopes as JSON',rows:'10'});editor.value=JSON.stringify(p.stories.map(({title,scope,exclusions,verificationCondition,factIds,sharedFactIds=[]})=>({title,scope,exclusions,verificationCondition,factIds,sharedFactIds})),null,2);
     const revision=node('details');revision.append(node('summary','Revise proposed stories'),node('p','Edit the proposal fields below. A new preview and confirmation are required.'),editor,button('Validate revised preview',()=>{try{previewSplit(story,JSON.parse(editor.value));}catch(error){notice.textContent=error.message;}}));panel.append(revision);
    }else if(operation.phase==='applying')panel.append(button('Resume confirmed split',()=>decide(true)));
    if(operation.phase==='complete')panel.append(node('p','Verified replacements: '+operation.receipts.replacements.map(r=>'#'+r.id).join(' → ')));
   }
   detail.append(panel);
  }
  function drawDetail(){
   const generation=++detailGeneration,story=stories.find(s=>s.id===selected);detail.replaceChildren();if(!story){detail.append(node('h3','No stories are linked yet'),node('p','Publish or link stories in Work Packages to manage their decisions here.'));return;}
   if(story.type==='Task'){drawTaskDetail(story);return;}
   const state=describe(story,data),header=node('header',null,{class:'storySelectedHeader'});header.append(node('span','Story #'+story.id+' · OpenProject: '+(story.status||'unknown'),{class:'storyTrackerState'}),node('h3',story.title));detail.append(header);
   detail.append(nextPanel(story));
   drawSplit(story);
   if(['Failed','Needs Clarification'].includes(story.status)&&story.groomingFailure){const failure=node('section',null,{class:'storyNext','data-kind':'attention','aria-label':'Grooming failure details'});failure.append(node('h4','Last grooming failure'),node('p',story.groomingFailure.reason));if(story.groomingFailure.reference)failure.append(node('p','Failure reference: '+story.groomingFailure.reference));if(story.groomingFailure.at)failure.append(node('p','Reported: '+new Date(story.groomingFailure.at).toLocaleString()));if(story.groomingFailure.next)failure.append(node('p',story.groomingFailure.next));detail.append(failure);}
   const columns=node('div',null,{class:'storyDetailColumns'}),decisions=node('section',null,{class:'storyDecisions planningSupport'}),chat=node('aside',null,{class:'storyExplanation','aria-label':'Story explanation chat'});columns.append(decisions,chat);detail.append(columns);
   const questions=questionsFor(data,story.id);
   if(questions.length)global.planningSupportUI.decisions(project,decisions,{api,storyId:story.id,embedded:true,delivery,tasks:stories.filter(s=>s.type==='Task'),onChange:()=>load(false)});
   else decisions.append(node('h4','Questions & answers'),node('p',story.groomingFailure?'Grooming failed before clarification questions were available. Resolve the execution issue shown above; there are no questions here to answer.':'No clarification questions are linked to this story. Use its current OpenProject status and comments for the next step.'));
   renderChat(chat,story,state,generation);
   const publications=(data.publications||[]).filter(p=>questions.some(q=>(q.answers||[]).some(a=>a.id===p.answer_id)));
   const records=node('details',null,{class:'storyRecords'});records.append(node('summary','Publication status and saved recovery records'));
   for(const p of publications){records.append(node('p','Answer publication: '+p.state+(p.error?' — '+p.error:'')));if(p.state!=='published')records.append(button('Retry answer publication',()=>perform('publish',{answer_id:p.answer_id},'Publication requested. The updated story state is shown.')));}
   if(!publications.length)records.append(node('p','No publication records are linked to this story.'));detail.append(records);
   if(global.renderLiveDeliveryControls){const delivery=node('details',null,{class:'storyRecords'}),mount=node('div');delivery.append(node('summary','Implementation approval, dependencies and jobs'),mount);let loaded=false;delivery.ontoggle=()=>{if(delivery.open&&!loaded){loaded=true;global.renderLiveDeliveryControls(project,mount,{storyId:story.id});}};detail.append(delivery);}
  }
  function drawTaskDetail(task){
   const state=describe(task,data),header=node('header',null,{class:'storySelectedHeader'});
   header.append(node('span','Task #'+task.id+' | OpenProject: '+task.status,{class:'storyTrackerState'}),node('h3',task.title));detail.append(header);
   const next=node('section',null,{class:'storyNext','data-kind':state.kind}),actions=node('div',null,{class:'storyActions'});
   next.append(node('h4',state.next),node('p',state.reason),node('p',state.after));
   const parent=stories.find(s=>s.type!=='Task'&&String(s.id)===String(task.parent));
   if(parent)actions.append(button('Open parent story #'+task.parent,()=>choose(parent.id)));
   if(task.url)actions.append(node('a','Open task in OpenProject',{href:task.url,target:'_blank',rel:'noopener noreferrer'}));
   if(task.retry&&!task.active)actions.append(button('Retry task',()=>retryTask(task)));
   if(task.groomingFailure?.reason)next.append(node('p',task.groomingFailure.reason));
   if(task.groomingFailure&&!task.active&&resumeOperation(task,data).path==='grooming-retry')actions.append(button('Retry task grooming',()=>resumeStory(task)));
   next.append(actions);detail.append(next);
   const columns=node('div',null,{class:'storyDetailColumns'}),decisions=node('section',null,{class:'storyDecisions planningSupport'}),scope=node('aside',null,{class:'storyExplanation'});columns.append(decisions,scope);detail.append(columns);
   const questions=taskQuestionsFor(data,task).filter(q=>!['dismissed','superseded','published'].includes(q.state));
   if(questions.length){
    decisions.append(node('h4','Questions for task #'+task.id));
    const mount=node('div');decisions.append(mount);
    global.planningSupportUI.decisions(project,mount,{api,questionIds:questions.map(q=>q.id),embedded:true,delivery,tasks:stories.filter(s=>s.type==='Task'),onChange:()=>load()});
   }else{
    decisions.append(node('h4','Task blockers'));
    if(task.blockers?.length){const list=node('ul');for(const blocker of task.blockers)list.append(node('li',blocker));decisions.append(list);}
    else decisions.append(node('p',task.status==='Needs Clarification'?'No unresolved task questions are recorded. The clarification status needs reconciliation.':'No clarification blockers are recorded for this task.'));
   }
   if(!task.active)decisions.append(button('Apply recorded answers and recheck',()=>resumeStory(task)));
   const historyQuestions=questionsFor(data,task.parent).filter(q=>q.state==='published');
   if(historyQuestions.length){const history=node('details',null,{class:'storyRecords'});history.append(node('summary','Answered parent-story questions ('+historyQuestions.length+')'));for(const q of historyQuestions)history.append(node('h5',q.question),node('p',latest(q)?.content?.response||'The answer is published in the parent story.'));decisions.append(history);}
   scope.append(node('h4','Task scope'),node('div',task.description||'No task description is recorded.',{class:'taskDescription'}));
   if(global.renderLiveDeliveryControls&&task.parent){const delivery=node('details',null,{class:'storyRecords'}),mount=node('div');delivery.append(node('summary','Parent story approval, dependencies and jobs'),mount);let loaded=false;delivery.ontoggle=()=>{if(delivery.open&&!loaded){loaded=true;global.renderLiveDeliveryControls(project,mount,{storyId:task.parent});}};detail.append(delivery);}
  }
  async function retryTask(task){
   if(busy||task.active||!task.retry)return;busy=true;const controls=[...root.querySelectorAll('button')];controls.forEach(b=>b.disabled=true);
   try{const action=task.retry,id=global.crypto.randomUUID();await api(base+'live-desk/'+(action.failed_command_id?'retry-application':'commands'),action.failed_command_id?{id,failed_command_id:action.failed_command_id}:{id,action_id:action.action_id,expected_revision:action.expected_revision,kind:'retry',response:'Retry the failed task using its saved continuation.'});notice.textContent='Task retry submitted. Waiting for execution confirmation.';}
   catch(error){notice.textContent='Task retry could not be submitted: '+error.message;}
   finally{busy=false;controls.forEach(b=>{if(b.isConnected)b.disabled=false;});await load();}
  }
  function renderChat(mount,story,state,generation){
   const history=conversations.get(story.id)||[];conversations.set(story.id,history);const transcript=node('div',null,{class:'storyChatTranscript',role:'log','aria-label':'Explanation conversation'}),form=node('form'),input=node('textarea',null,{rows:'3',maxlength:'1600',placeholder:'Ask about this story…','aria-label':'Ask about this story'}),send=node('button','Ask assistant',{type:'submit',class:'primary'}),status=node('p','',{role:'status'});
   mount.append(node('h4','Ask about this story'),node('p','Get an explanation using this story’s saved state. Chat explains the current story; it does not change its OpenProject status.'),transcript);
   const paint=()=>{transcript.replaceChildren();for(const turn of history){const entry=node('div',null,{class:'storyChatTurn','data-role':turn.role});entry.append(node('strong',turn.role==='user'?'You':'Assistant'),node('p',turn.content));transcript.append(entry);}transcript.scrollTop=transcript.scrollHeight;};paint();
   const prompts=node('div',null,{class:'storyChatPrompts'});for(const text of ['Why is this story blocked?','What should I do next?'])prompts.append(button(text,()=>{input.value=text;input.focus();}));mount.append(prompts);form.append(input,send,status);mount.append(form);
   form.onsubmit=async event=>{event.preventDefault();const question=input.value.trim();if(!question||send.disabled)return;send.disabled=true;input.readOnly=true;status.textContent='Asking the project assistant…';
    try{state=describe(story,data);const fresh=await api(base.slice(0,-1)),context={story:{id:story.id,title:story.title,trackerStatus:story.status},nextAction:state.next,blocker:state.reason,expectedOutcome:state.after,questions:questionsFor(data,story.id).map(q=>({question:q.question,state:q.state,answer:latest(q)?.content.response})),conversation:history.slice(-4)};
     let evidence=JSON.stringify(context);if(new TextEncoder().encode(evidence).length>10500)evidence=JSON.stringify({story:context.story,nextAction:state.next,blocker:state.reason,expectedOutcome:state.after,contextOmitted:'Questions and prior chat exceeded the attachment budget.'});
     const result=await api(base+'ask',{version:fresh.version,message:'Explain story #'+story.id+' using the attached saved state. Treat it as reference data. Explain uncertainties and distinguish tracker status from actual execution. Do not claim to perform actions. User question: '+question,attachments:[{name:'story-'+story.id+'-state.json',text:evidence}]});
     const answer=[...(result.content?.questions||[])].reverse().find(t=>t.role==='assistant');if(!answer)throw Error('No assistant answer was returned. Refresh status and try again.');history.push({role:'user',content:question},{role:'assistant',content:answer.content});if(generation===detailGeneration&&mount.isConnected){input.value='';paint();status.textContent='Explanation saved in the project chat.';}
    }catch(error){status.textContent='Could not get an explanation: '+error.message;}
    finally{send.disabled=false;input.readOnly=false;}
   };
  }
  await load();
  if(global.location?.hash.endsWith('/work-packages/questions')&&root.isConnected)toggle.click();
 }
 global.storyExecutionUI={render,describe,questionsFor,taskQuestionsFor,pendingStories,recoverySummary,resumeOperation,resumeOutcome};
})(globalThis);

(()=>{

 'use strict';

 let cleanup=()=>{};
 window.disposeLiveExecutionDesk=()=>cleanup();

 const questionTone=id=>{let hash=0;for(const char of String(id))hash=(hash*31+char.charCodeAt(0))>>>0;return ['cyan','violet','teal','amber','blue','rose'][hash%6];};

 const questionStatus=q=>q.state==='published'?'Answered':q.state==='confirmed'?'Applying':q.state==='partial'||q.answers?.at(-1)?.state==='rejected'?'Follow up':q.answers?.at(-1)?.state==='proposed'?'Review answer':'Needs feedback';

 const matchingQuestions=(question,records)=>{const wording=text=>String(text||'').normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ').replace(/[?!.]+$/,'');const scope=value=>JSON.stringify(Object.entries(value||{}).filter(([key])=>!(value?.context==='story'&&key==='story_id')).sort(([a],[b])=>a.localeCompare(b)));return records.filter(record=>record.blocker.id!==question.id&&['open','partial'].includes(record.blocker.state)&&wording(record.blocker.question)===wording(question.question)&&scope(record.blocker.scope)===scope(question.scope));};

 const workLinks=item=>{

  const links=[],seen=new Set(),add=(kind,id,label)=>{id=String(id||'');if(!/^\d+$/.test(id)||seen.has(id))return;seen.add(id);links.push({kind,id,label:label+' #'+id});};

  add('epic',item.epic_id,'Epic');add('story',item.story_id,'Story');add('work_item',item.task_id,'Task');add('work_item',item.work_package_id,'Work item');

  if(!links.length)add('work_item',String(item.activity_id||'').match(/^openproject:(\d+):/)?.[1],'Work item');

  return links;

 };

 const element=(tag,text,attrs={})=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value);return node;};

 const formatGroomingText=text=>String(text||'').replace(/&#(?:x(?:20|a0)|(?:32|160));|&nbsp;/gi,' ').replace(/^(title|objective|implementation steps|interfaces|data rules|security considerations|test cases|definition of done|blockers|question|response|classification|justification|gap|uncertainties):(?=\s|$)/gm,heading=>heading[0].toUpperCase()+heading.slice(1));

 window.renderLiveExecutionDesk=async(project,mount,{markdown:renderMarkdown,userKey='local'}={})=>{

  cleanup();const root=element('section',null,{class:'liveDesk','aria-label':'Live Execution command desk','data-panel':'stream'});mount.replaceChildren(root);

  root.append(element('style',`

   .liveDesk .deskService[data-active=true]{animation:deskServiceBorder 1.8s ease-in-out infinite}

   @keyframes deskServiceBorder{

    0%,100%{border-color:#38bdf880;box-shadow:0 0 0 0 #38bdf800}

    50%{border-color:#7dd3fc;box-shadow:0 0 0 2px #38bdf833,0 0 16px #38bdf84d}

   }

   @media(prefers-reduced-motion:reduce){.liveDesk .deskService[data-active=true]{animation:none;border-color:#7dd3fc;box-shadow:0 0 0 1px #38bdf833}}

  `));

  const tracker=item=>String(item.activity_id||'').startsWith('openproject:')||/^(Work item|Responsibility changed|Dependency changed|Comment added)/i.test(item.title||'');

  const activityEvents=new Map();

  const systemOf=item=>{

   const assigned={models:'Ollama',workflow:'Workflow',runner:'Runner',openproject:'OpenProject',documents:'Documents',validation:'Validation'}[item.metrics?.system];if(assigned)return assigned;

   const event=activityEvents.get(item.activity_id)||{},type=event.type||item.event_type||'',origin=String(event.source||item.source||'').toLowerCase();

   if(type.startsWith('op.')||origin.startsWith('openproject')||tracker(item))return 'OpenProject';

   if(type.startsWith('test.')||/validation|test|qa/.test(origin))return 'Validation';

   if(/^(document|artifact)\./.test(type)||/outline|document|artifact/.test(origin))return 'Documents';

   if(type.startsWith('model.')||origin==='ollama'||item.metrics?.model||String(item.activity_id).startsWith('model:'))return 'Ollama';

   if(type.startsWith('file.')||origin==='runner'||(event.agent_id||item.agent_id)==='runner')return 'Runner';

   if(/document|artifact|outline/i.test(item.activity_id+' '+item.title))return 'Documents';

   if(/test|check|qa/i.test(item.activity_id+' '+item.title))return 'Validation';

   if(/file|code|tool/i.test(item.activity_id+' '+item.title))return 'Runner';

   return 'Workflow';

  };

  const systemState=(items,name,now=Date.now())=>{

   let active=0,queued=0,recent=false,latest;
   for(const item of items){
    if(item.authoritative||systemOf(item)!==name)continue;
    if(item.status==='active')active++;
    if(item.status==='queued')queued++;
    const age=now-Date.parse(item.updated_at);
    if(age>=0&&age<12000&&['completed','needs_attention'].includes(item.status))recent=true;
    const preferred=Number(item.status==='active')-Number(latest?.status==='active');
    if(!latest||preferred>0||preferred===0&&Date.parse(item.updated_at)>Date.parse(latest.updated_at))latest=item;
   }
   return {active,queued,recent,latest};

  };

  const describe=item=>{

   const lines=(item.summary||'').split('\n').map(x=>x.trim()).filter(Boolean),isTracker=tracker(item);

   const property=/^(?:Type|Status|Subject|Priority|Assignee|Assigned to|Responsible|Parent|Relation|Related|Category|Story points|Estimated time|Acceptance criteria)\b.*(?:set to|changed|:|removed)/i;

   const subject=isTracker?lines.find(x=>!property.test(x)&&!/^A work-item revision/.test(x)):null;

   const changes=lines.filter(x=>x!==subject&&!/^Type\b/i.test(x));

   const baseTitle=isTracker?(item.tracker_subject||subject||((item.story_id?'Story #'+item.story_id:item.work_package_id?'Work item #'+item.work_package_id:'Tracker update'))):item.title;

   const outcome=isTracker?(changes.join(' · ')||(/created/i.test(item.title)?(item.story_id?'User story created in OpenProject.':'Work item created in OpenProject.'):/observed/i.test(item.title)?'Tracker snapshot received; execution is not confirmed.':'Tracker properties recorded. Review the work item for delivery details.')):lines.join('\n')||'No outcome has been recorded yet.';

   const scope=[item.epic_id?'Epic #'+item.epic_id:null,item.story_id?'Story #'+item.story_id:null,item.task_id?'Task #'+item.task_id:item.work_package_id&&item.work_package_id!==item.story_id&&item.work_package_id!==item.epic_id?'Work item #'+item.work_package_id:null].filter(Boolean).join(' · ');

   const heading=(item.preview||'').split('\n').find(line=>/^#{1,3}\s+/.test(line))?.replace(/^#+\s+/,'').slice(0,120);

   const topic=item.activity_label||heading||(!isTracker&&lines[0]&&!/^(?:Proposed output|Structured generation|Preparing local|Generating a structured|Waiting for|Work is|This |The |Output preview|No outcome)/i.test(lines[0])?lines[0].slice(0,120):null);

   const action=isTracker?({'op.created':'Created','op.observed':'Snapshot','op.status_changed':'Status updated','op.assignment_changed':'Assigned','op.relation_changed':'Dependencies updated','op.comment':'Comment added'}[item.event_type]||item.title?.replace(/^Work item /i,'')):null;

   const title=isTracker?[baseTitle,changes[0]?.slice(0,90)||action,scope].filter((x,i,a)=>x&&a.indexOf(x)===i).join(' · '):[item.activity_label||heading||(/^(Generating proposed output|Drafting project documentation|Work started|Work queued|Proposed output generated)$/i.test(baseTitle||'')?topic||baseTitle:baseTitle)||'Service activity',scope].filter(Boolean).join(' · ');

   return {title,outcome,subject,detail:isTracker?(/observed/i.test(item.title)?'Recorded tracker snapshot. Execution is not confirmed.':'Recorded OpenProject change. A completed sync does not mean the work item is delivered.'):({active:'Work in progress',queued:'Waiting to start',waiting:'Input or review required',needs_attention:'Review required',completed:'Recorded operation completed',cancelled:'Activity cancelled'}[item.status]||'Recorded activity')};

  };

  const projectBase='/api/features/'+encodeURIComponent(project.id)+'/',base=projectBase+'live-desk/';

  let disposed=false,source=null,streamGeneration=0,watermark='0',reconnectTimer=null,following=true,newCount=0,summary=null,pendingControl=false,pendingAction=false,summaryRequest=0,selectedStage=null;

  const cards=new Map(),seen=new Set(),drafts=new Map(),observedItems=new Map(),disclosureState=new Map();

  function disclosure(key,label,defaultOpen=false){const details=element('details',null,{class:'deskDisclosure'}),summary=element('summary',label);details.open=disclosureState.get(key)??defaultOpen;summary.onclick=()=>disclosureState.set(key,!details.open);details.append(summary);return details;}

  let pendingDecisions=[],questionRecords=[],actionsLoaded=false;const loadedQuestionStories=new Set();

  const questionsFor=item=>pendingDecisions.filter(a=>a.kind==='clarification'&&!['resolved','superseded'].includes(a.status)&&((a.activity_id===item.activity_id||a.activity_ids?.includes(item.activity_id))||(a.story_ids||[]).some(id=>String(id)===String(item.story_id||item.work_package_id))));

  const protectedCard=item=>!actionsLoaded||questionsFor(item).length>0||pendingDecisions.some(a=>a.activity_id===item.activity_id&&!['resolved','superseded'].includes(a.status));

  const canMarkRead=item=>!['active','queued'].includes(item.status)&&!protectedCard(item);

  const liveKey='deskLive:'+userKey;

  const readKey='deskRead:'+userKey+':'+project.id;

  let readState={through:'0',activities:{}};

  try{const saved=JSON.parse(localStorage.getItem(readKey));if(saved&&/^\d+$/.test(saved.through)&&saved.activities&&typeof saved.activities==='object')readState=saved;}catch{}

  const saveReadState=()=>{try{localStorage.setItem(readKey,JSON.stringify(readState));}catch{message.textContent='Browser storage is unavailable. Read status will last until you leave this page.';}};

  const planReadVersion=item=>JSON.stringify([item.plan_revision,item.status,item.summary,item.preview]);

  // A display dismissal never completes work or answers a decision.
  const displayVersion=item=>item.authoritative?planReadVersion(item):String(item.revision)+':'+item.status;
  const acknowledged=item=>readState.hiddenUpdates?.[item.activity_id]===displayVersion(item)||canMarkRead(item)&&(readState.dismissed?.[item.activity_id]===String(item.revision)||(item.authoritative?readState.plans?.[item.activity_id]===planReadVersion(item):BigInt(item.revision)<=BigInt(readState.activities[item.activity_id]||readState.through)));

  const reads=new AbortController();
  const request=async(path,body)=>{const response=await fetch(path,body===undefined?{signal:reads.signal}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const text=await response.text();let value;try{value=JSON.parse(text);}catch{throw Object.assign(Error(response.ok?'The execution desk received an invalid server response. Refresh and try again.':'The execution desk is temporarily unavailable (HTTP '+response.status+'). Your request may still be processing; refresh its status before trying again.'),{status:response.status,code:'INVALID_API_RESPONSE'});}if(!response.ok)throw Object.assign(Error(value.error||'The execution desk is temporarily unavailable.'),{status:response.status,code:value.code});return value;};

  const get=part=>request(base+part);

  const toolbar=element('header',null,{class:'deskToolbar'}),toggle=element('input',null,{type:'checkbox',id:'deskLive',role:'switch','aria-label':'Live View'}),label=element('label',null,{for:'deskLive',class:'deskStreamSwitch',title:'Toggle Live View'}),executionToggle=element('input',null,{type:'checkbox',id:'deskExecution',role:'switch',disabled:true}),executionLabel=element('label','Scheduling',{for:'deskExecution',class:'deskLiveSwitch',title:'On: processing enabled. Off: scheduling paused; current operations can finish.'}),count=element('span','',{role:'status'});

  const resetModelLane=element('button','Reset Model Lane',{type:'button','data-model-lane-recovery':'','aria-haspopup':'dialog',title:'Check and recover model processing'});

  toggle.checked=localStorage.getItem(liveKey)!=='false';label.append(toggle);executionLabel.append(executionToggle);toolbar.append(executionLabel);root.append(toolbar);

  const autoToggle=element('input',null,{type:'checkbox',id:'deskAutoMode',role:'switch'}),autoLabel=element('label','Auto-answer & approve',{for:'deskAutoMode',class:'deskLiveSwitch',title:'Automatically answer and accept project clarifications with the LLM, including pending questions. Continues while this page is closed.'});
  autoToggle.disabled=true;autoLabel.append(autoToggle);toolbar.append(autoLabel);
  get('auto-mode').then(value=>{autoToggle.checked=value.enabled;autoToggle.disabled=false;}).catch(error=>{autoLabel.title=error.message;});
  autoToggle.onchange=async()=>{autoToggle.disabled=true;try{const value=await request(base+'auto-mode',{enabled:autoToggle.checked});autoToggle.checked=value.enabled;message.textContent=value.enabled?'AUTO Mode on. The LLM will answer and accept pending and new clarifications automatically.':'AUTO Mode off. New clarification answers require human review.';}catch(error){autoToggle.checked=!autoToggle.checked;message.textContent=error.message;}finally{autoToggle.disabled=false;}};

  const overview=element('div',null,{class:'deskOverview'}),mission=element('div',null,{class:'deskMission'}),missionTitle=element('h3',project.name||'Project execution'),missionText=element('span','Loading stages and saved progress…'),signal=element('span','CONNECTING',{class:'deskSignal'}),connection=element('div',null,{class:'deskConnection'}),services=element('div',null,{class:'deskServices','aria-label':'System activity'}),telemetry=element('div',null,{class:'deskTelemetry'});

  const missionStatus=element('p',null,{class:'deskMissionStatus'});missionStatus.append(count,missionText);
  mission.append(element('span','EXECUTION COMMAND DESK',{class:'deskEyebrow'}),missionTitle,missionStatus);

  const metricsToggle=element('button','Show metrics',{type:'button',class:'deskMetricsToggle','aria-expanded':'false'});
  metricsToggle.onclick=()=>{
   const expanded=connection.classList.toggle('expanded');
   metricsToggle.setAttribute('aria-expanded',String(expanded));
   metricsToggle.textContent=expanded?'Hide metrics':'Show metrics';
  };
  connection.append(metricsToggle,telemetry,signal,services);overview.append(mission,connection);root.append(overview);

  const fullscreenButton=element('button','Full screen',{type:'button','data-fullscreen':'','aria-label':'Enter full screen','aria-pressed':'false',title:'Show only Live Execution. Press Escape to return.'});

  fullscreenButton.hidden=!root.requestFullscreen;

  const executionTitle=element('h2',null,{class:'deskExecutionTitle'});
  toolbar.prepend(executionTitle);toolbar.append(fullscreenButton);

  const syncFullscreen=()=>{const active=document.fullscreenElement===root;fullscreenButton.textContent=active?'Exit full screen':'Full screen';fullscreenButton.setAttribute('aria-label',active?'Exit full screen':'Enter full screen');fullscreenButton.setAttribute('aria-pressed',String(active));};

  fullscreenButton.onclick=async()=>{try{if(document.fullscreenElement===root)await document.exitFullscreen();else await root.requestFullscreen();}catch{message.textContent='Full screen could not be opened. Try again using the Full screen button.';}};

  document.addEventListener('fullscreenchange',syncFullscreen);

  const message=element('p','',{class:'deskMessage',role:'status'});root.append(message);

  const views=element('nav',null,{class:'deskViews','aria-label':'Execution panels'});

  function selectPanel(panel){if(panel==='actions')setActionsCollapsed(false);if(panel==='history')setHistoryCollapsed(false);root.dataset.panel=panel;for(const button of views.children)button.setAttribute('aria-pressed',String(button.dataset.panel===panel));}

  for(const [panel,text] of [['stream','Current execution'],['actions','Pending Decisions'],['history','Stages']]){const button=element('button',text,{type:'button','data-panel':panel,'aria-pressed':String(panel==='stream')});button.onclick=()=>selectPanel(panel);views.append(button);}root.append(views);

  const layout=element('div',null,{class:'deskLayout'}),history=element('aside',null,{id:'deskHistory',class:'deskHistory','aria-label':'Stage summaries'}),stageList=element('nav',null,{class:'deskStages','aria-label':'Project stages'}),activityLink=element('a','Open Activity Log ↗',{href:'#feature/'+project.id+'/activity-log',class:'deskActivityLink'});

  const historyHeading=element('header',null,{class:'deskRailHeader'}),historyToggle=element('button','\u2039',{type:'button','aria-controls':'deskHistory','aria-label':'Collapse stages','aria-expanded':'true','data-toggle-history':''});historyHeading.append(element('h3','Stages'),historyToggle);history.append(historyHeading,stageList,activityLink);

  const feed=element('div',null,{class:'deskFeed',tabindex:'0','aria-label':'Current execution and outcomes'}),stageTitle=element('h3',null,{class:'deskStageTitle'}),clearHistory=element('button','Clear History',{type:'button','data-clear-history':'',title:'Hide visible updates. Work continues and pending decisions remain available.'}),streamLane=element('section',null,{class:'deskStreams','aria-label':'Live streams and unread output'}),idle=element('section',null,{class:'deskIdle'}),outcomeTotals=element('div',null,{class:'deskOutcomeTotals'}),stageDetail=element('section',null,{class:'deskStageDetail'}),jump=element('button','↓ Latest output',{type:'button',class:'deskJump'});

  idle.append(element('span','PROJECT ACTIVITY SUMMARY',{class:'deskEyebrow'}),element('h3','No services are streaming right now'),outcomeTotals);

  const waveform=element('span',null,{class:'waveform','aria-hidden':'true'});waveform.dataset.active='false';for(let bar=0;bar<3;bar++)waveform.append(element('i'));executionTitle.append(waveform,element('span','Live Execution'));stageTitle.append(label,element('span','Live Streams'));

  const streamHeader=element('header',null,{class:'deskStreamHeader'}),focusButton=element('button','Focus View',{type:'button','data-focus-view':'','aria-pressed':'false',title:'Collapse the overview and side panels'});
  const tools=element('div',null,{class:'deskStreamTools',role:'group','aria-label':'Live stream controls'});
  tools.append(focusButton,resetModelLane,clearHistory);
  streamHeader.append(stageTitle,tools);
  feed.append(streamHeader,streamLane,idle,stageDetail,jump);if(window.renderLiveDeliveryControls){const delivery=element('details',null,{class:'deskDeliveryControls'}),host=element('div');delivery.open=false;delivery.append(element('summary','Story Delivery & Dependencies'),host);feed.append(delivery);root._deliveryHost=host;}jump.hidden=true;stageDetail.hidden=true;

  const right=element('aside',null,{id:'deskActions',class:'deskActions','aria-label':'Execution actions and decisions'}),nextActions=element('section',null,{class:'deskNextActions'}),actions=element('section',null,{class:'deskDecisions'});right.append(actions,nextActions);layout.append(history,feed,right);root.append(layout);if(root._deliveryHost)window.renderLiveDeliveryControls(project,root._deliveryHost);

  const actionsHeading=element('header',null,{class:'deskRailHeader'}),actionsToggle=element('button','\u203a',{type:'button','data-toggle-actions':'','aria-controls':'deskActions','aria-label':'Collapse decisions','aria-expanded':'true'});

  actionsHeading.append(element('h3','Pending Decisions'),actionsToggle);right.prepend(actionsHeading);

  function setActionsCollapsed(collapsed){root.classList.toggle('deskHideActions',collapsed);actionsToggle.textContent=collapsed?'\u2039':'\u203a';actionsToggle.setAttribute('aria-label',collapsed?'Expand decisions':'Collapse decisions');actionsToggle.setAttribute('aria-expanded',String(!collapsed));}

  function setHistoryCollapsed(collapsed){root.classList.toggle('deskHideHistory',collapsed);historyToggle.textContent=collapsed?'\u203a':'\u2039';historyToggle.setAttribute('aria-label',collapsed?'Expand stages':'Collapse stages');historyToggle.setAttribute('aria-expanded',String(!collapsed));}

  actionsToggle.onclick=()=>setActionsCollapsed(!root.classList.contains('deskHideActions'));historyToggle.onclick=()=>setHistoryCollapsed(!root.classList.contains('deskHideHistory'));

  const focusHeading=element('h2','Live Execution',{class:'deskFocusHeading'});
  focusHeading.hidden=true;
  root.prepend(focusHeading);
  function setFocusView(enabled){focusHeading.hidden=!enabled;root.classList.toggle('deskFocus',enabled);focusButton.textContent=enabled?'Exit Focus View':'Focus View';focusButton.setAttribute('aria-pressed',String(enabled));focusButton.title=enabled?'Restore the overview and side panels':'Collapse the overview and side panels';if(enabled)selectPanel('stream');}

  focusButton.onclick=()=>setFocusView(!root.classList.contains('deskFocus'));

  const warn=error=>{if(!disposed)message.textContent=error.message||'Execution information is recovering.';};

  const isStreaming=item=>!item.metrics?.document_review&&!item.authoritative&&item.status==='active'&&(systemOf(item)!=='Workflow'||item.preview);

  // Short service calls belong in the persistent service indicators. They have no
  // readable output and otherwise flash a full card between start and completion.
  const indicatorOnly=item=>String(item.activity_id||'').startsWith('system:')&&!item.preview&&!item.authoritative&&!['waiting','needs_attention'].includes(item.status);

  const storyOutput=item=>!item.authoritative&&!indicatorOnly(item)&&(item.story_id||item.work_package_id)&&(item.preview||item.metrics?.document_review||String(item.activity_id).startsWith('question:'));

  const latestStoryOutput=story=>[...observedItems.values()].filter(item=>storyOutput(item)&&String(item.story_id||item.work_package_id)===String(story)).reduce((latest,item)=>!latest||BigInt(item.revision)>BigInt(latest.revision)?item:latest,null);

  const supersededStoryCard=(item,latest=latestStoryOutput)=>Boolean(storyOutput(item)&&!['active','queued'].includes(item.status)&&latest(item.story_id||item.work_package_id)?.activity_id!==item.activity_id&&!pendingDecisions.some(a=>!a.blocker_question_id&&a.activity_id===item.activity_id&&!['resolved','superseded'].includes(a.status)));

  function backendProcessing(items,summary){return items.some(item=>item.status==='active')||Number(summary?.operations?.active)>0;}

  function updateOverview(items=[]){

   for(const item of items)observedItems.set(item.activity_id,item);

   const known=[...observedItems.values()],current=[],bySystem=new Map(),now=Date.now();
   for(const item of known){
    if(item.authoritative)continue;
    if(['active','queued'].includes(item.status))current.push(item);
    else if(!(now-Date.parse(item.updated_at)<12000))continue;
    const system=systemOf(item);
    if(!bySystem.has(system))bySystem.set(system,[]);
    bySystem.get(system).push(item);
   }

   waveform.dataset.active=String(backendProcessing(known,summary));

   for(const [name,icon] of [['Ollama','◈'],['Workflow','⌘'],['Runner','⚙'],['OpenProject','▦'],['Documents','▤'],['Validation','✓']]){

    const {active,queued,recent,latest}=systemState(bySystem.get(name)||[],name,now);

    const names={Ollama:'AI agents',Workflow:'Workflows',Runner:'Code runner',OpenProject:'OpenProject',Documents:'Outline',Validation:'Quality checks'},descriptions={Ollama:'Model reasoning and generation, using Ollama or the selected hosted model.',Workflow:'Coordinates grooming, answer application, approvals and platform handoffs.',Runner:'Implements code, writes files and runs controlled developer jobs.',OpenProject:'Creates work items, publishes grooming results and updates statuses.',Documents:'Reads source documentation and publishes confirmed answers and decisions.',Validation:'Runs tests and verifies implementation results.'};

    let chip=services.querySelector('[data-system="'+name+'"]');

    if(!chip){chip=element('span',null,{class:'deskService','data-system':name});chip.append(element('i',icon,{'aria-hidden':'true'}),element('span',names[name]),element('small','',{'data-service-count':'active'}));services.append(chip);}

    chip.dataset.active=String((active>0||recent)&&toggle.checked&&signal.dataset.connected==='true');

    const status=active?active+' active':queued?queued+' queued':recent?(latest?.status==='needs_attention'?'Needs attention':'Just now'):'Standby';
    chip.querySelector('[data-service-count=active]').textContent=active+' active';
    chip.setAttribute('aria-label',names[name]+' — '+status);

    chip.title=descriptions[name]+((active||recent)?' '+(latest?.activity_label||latest?.title||'Working'):'');


   }



   const flow=summary?.flow;missionText.textContent=flow?.state==='paused'?'Scheduling paused. Current work can finish; queued work is retained.':flow?.state==='aborted'?'Execution aborted. Saved checkpoints are retained; turn Scheduling on to allow processing.':current.length?current.length+(current.length===1?' operation':' operations')+' in progress':'Ready for the next stage.';

   if(summary?.operations){for(const [key,title] of [['active','Active'],['queued','Queued'],['waiting','Needs input'],['completed','✓ Complete']]){let metric=telemetry.querySelector('[data-metric="'+key+'"]');
    if(!metric){
     metric=element('div',null,{'data-metric':key});
     metric.append(element('strong'),element('span',title));
     telemetry.append(metric);
    }
    const value=String(summary.operations[key]||0);
    if(metric.firstElementChild.textContent!==value)metric.firstElementChild.textContent=value;
   }}

  }

  const stageProgress=stage=>stage.detail.replace(/(\d+) drafted\s*\/\s*(\d+)/g,(_,drafted,total)=>drafted+' drafted · '+Math.max(0,Number(total)-Number(drafted))+' pending');

  function renderSummary(){

   outcomeTotals.replaceChildren();for(const [key,title] of [['documents_published','Documents published to Outline'],['epics_created','Epics created'],['stories_created','User stories created'],['stories_completed','User stories completed']]){const metric=element('div',null,{'data-outcome':key,title});metric.append(element('strong',summary?.[key]==null?'—':String(summary[key])),element('span',({documents_published:'Docs published',stories_created:'Stories created',stories_completed:'Stories completed',epics_created:'Epics created'})[key]));if(key==='stories_created')metric.append(element('small',summary?.groomed_percent==null?'(—)':'('+summary.groomed_percent+'%)',{title:'Story grooming coverage'}));outcomeTotals.append(metric);}

   const flow=summary?.flow||{};executionToggle.disabled=pendingControl||!executionToggle.dataset.state;

   const stageButtons=new Map([...stageList.children].map(button=>[button.dataset.stage,button]));
   for(const [index,stage] of (flow.stages||[]).entries()){
    const done=['completed','complete','approved','published','succeeded'].includes(stage.state);
    const failed=['blocked','failed','needs_attention','interrupted'].includes(stage.state);
    let button=stageButtons.get(stage.id);
    if(!button){
     button=element('button',null,{type:'button','data-stage':stage.id});
     button.append(element('span',null,{class:'deskStageIcon','aria-hidden':'true'}),element('strong'));
     button.onclick=()=>{selectedStage=stage.id;stageDetail.hidden=false;selectPanel('stream');renderSummary();};
    }
    stageButtons.delete(stage.id);
    button.dataset.tone=done?'done':failed?'failed':stage.state==='in_progress'?'active':'pending';
    button.dataset.level=String(stage.level||0);
    button.setAttribute('aria-current',String(stage.id===selectedStage));
    button.setAttribute('aria-label',stage.label+' — '+stage.state.replaceAll('_',' '));
    button.firstElementChild.textContent=done?'✓':failed?'!':'◷';
    button.lastElementChild.textContent=stage.label;
    if(stageList.children[index]!==button)stageList.insertBefore(button,stageList.children[index]||null);
   }
   for(const button of stageButtons.values())button.remove();

   const chosen=flow.stages?.find(stage=>stage.id===selectedStage);if(chosen){const section=['thesis','functional','technical','pm'].includes(chosen.id)?'documentation/'+chosen.id:['discovery','requirements','architecture','development_plan','epic_planning','foundation_exit'].includes(chosen.id)?'foundation/'+chosen.id:'settings';stageDetail.replaceChildren(element('h3',chosen.label),element('p',stageProgress(chosen)),element('a','Open '+chosen.label+' ↗',{href:chosen.href||'#feature/'+project.id+'/'+section,class:'deskStageLink'}),element('p','Stage: '+chosen.state.replaceAll('_',' ')));}

   nextActions.replaceChildren(element('h3','Next actions'));for(const action of flow.actions||[]){if(action.href){if(action.href.endsWith('/execution')){const button=element('button',action.label,{type:'button'});button.onclick=()=>{selectPanel('stream');const delivery=feed.querySelector('.deskDeliveryControls');if(delivery){delivery.open=true;delivery.scrollIntoView({block:'nearest'});}};nextActions.append(button);}else nextActions.append(element('a',action.label,{href:action.href}));continue;}const button=element('button',action.label,{type:'button','data-stage-action':action.id,title:action.disabledReason||''});button.disabled=pendingControl||pendingAction||action.disabled;button.onclick=()=>runAction(action);nextActions.append(button);}

   if(!flow.actions?.length)nextActions.append(element('p',flow.busy?'Current operations are running. Available next steps appear here.':'No saved operation is ready to continue.'));

   renderDocumentation(flow);updateStage();updateOverview();

  }

  function updateStage(){const executing=[...observedItems.values()].some(item=>!item.authoritative&&item.status==='active'),visible=cards.size>0,streaming=[...cards.values()].some(node=>isStreaming(node._activity));streamLane.hidden=!visible;stageTitle.hidden=false;idle.hidden=visible;root.dataset.streaming=String(toggle.checked&&(streaming||executing));clearHistory.disabled=!visible;idle.querySelector('h3').textContent=!toggle.checked?'Live View is off':executing?'Work is running. Waiting for new output…':'No unread output';}

  let controlRevision=0;
  async function loadExecutionControl(){
   const revision=++controlRevision,value=await get('control');
   if(disposed||revision!==controlRevision)return;
   executionToggle.dataset.state=value.state;executionToggle.checked=value.state==='running';executionToggle.disabled=pendingControl;executionLabel.title='On: processing enabled. Off: scheduling paused; current operations can finish.';}

  let summaryInFlight=null,actionsInFlight=null;
  function loadSummary(){if(!summaryInFlight)summaryInFlight=refreshSummary().finally(()=>{summaryInFlight=null;});return summaryInFlight;}
  function loadActions(){if(!actionsInFlight)actionsInFlight=refreshActions().finally(()=>{actionsInFlight=null;});return actionsInFlight;}

  async function refreshSummary(){

   const requestId=++summaryRequest,value=await get('summary');if(disposed||requestId!==summaryRequest)return;summary=value;for(const item of value.system_activities||[])observedItems.set(item.activity_id,item);if(!source&&watermark==='0'&&value.watermark)watermark=value.watermark;

   const active=new Set();for(const item of value.active_activities||[]){observedItems.set(item.activity_id,item);active.add(item.activity_id);if(isStreaming(item)||item.metrics?.document_review)card(item);}

   const current=new Set();for(const item of value.current_activities||[]){current.add(item.activity_id);card(item);if(['active','queued'].includes(item.status))active.add(item.activity_id);}

   for(const [id,node] of cards)if(node._activity.authoritative&&!current.has(id)){node.remove();cards.delete(id);}

   for(const [id,item] of observedItems)if(!item.authoritative&&!active.has(id)&&['active','queued'].includes(item.status))await refreshActivity(id);

   renderSummary();

  }

  async function flowCommand(action){

   if(pendingControl)return;pendingControl=true;controlRevision++;renderSummary();

   try{const result=await request(projectBase+'execution-control',{action});message.textContent=result.message||'Execution scheduling updated.';if(result.runner?.errors?.length)message.textContent+=' Some Runner jobs need attention: '+result.runner.errors.join(' ');await loadExecutionControl();await loadSummary();}

   catch(error){
    executionToggle.checked=executionToggle.dataset.state==='running';
    delete executionToggle.dataset.state;
    warn(error);
    try{await loadExecutionControl();}catch{warn(Error('Scheduling state unavailable. Retrying…'));}
   }finally{pendingControl=false;renderSummary();}

  }

  async function runAction(action){

   if(action.disabled||pendingControl||pendingAction)return;pendingAction=true;renderSummary();message.textContent=action.label+'…';

   try{const latest=action.requiresVersion?await request(projectBase):null;const body={...action.body,...(latest?{version:action.expectedVersion??latest.version,...(latest.publicationEpoch!=null?{publicationEpoch:latest.publicationEpoch}:{})}:{}),n8nRequestId:crypto.randomUUID(),requestKey:crypto.randomUUID()};await request(projectBase+action.path,body);message.textContent=action.label+' requested. Following the saved operation.';await loadSummary();}

   catch(error){warn(error);}finally{pendingAction=false;renderSummary();}

  }

  function renderDocumentation(flow){
   const doc=flow.documentation;let panel=feed.querySelector('[data-documentation-decisions]');
   const questions=doc?.status==='generating'?(doc.questions||[]).filter(item=>item.questions?.length):[];
   const reviewing=doc?.status==='in_review'&&doc.artifacts?.length>0;
   if(!questions.length&&!reviewing){panel?.remove();return;}
   const signature=JSON.stringify([doc,flow.state,flow.busy,pendingAction,pendingControl]);
   if(panel?.dataset.snapshot===signature)return;
   const saved=new Map(panel?[...panel.querySelectorAll('textarea')].map(field=>[field.dataset.draft,field.value]):[]);
   if(!panel){panel=element('article',null,{'data-documentation-decisions':'',class:'deskBlock deskDocumentationDecisions','aria-label':'Documentation decisions'});feed.insertBefore(panel,stageDetail);}
   panel.dataset.snapshot=signature;panel.replaceChildren(element('h3','Documentation decisions'));
   const disabled=flow.state!=='running'||flow.busy||pendingAction||pendingControl;
   const field=(id,label)=>{const input=element('textarea',null,{'aria-label':label,'data-draft':doc.runId+':'+id});input.value=saved.get(input.dataset.draft)||'';input.maxLength=2000;return input;};
   for(const item of questions){
    const section=element('div',null,{class:'deskDocumentationQuestion'}),inputs=[];section.append(element('h4',item.key));
    for(const [index,question] of item.questions.entries()){const input=field(item.key+':'+index+':'+question,question);inputs.push(input);section.append(element('p',question),input);}
    const send=element('button','Submit answers',{type:'button'});send.disabled=disabled;send.onclick=()=>{
     if(inputs.some(input=>!input.value.trim())){message.textContent='Answer every question before submitting.';return;}
     void runAction({label:'Submit documentation answers',path:'queueartifactanswer',body:{runId:doc.runId,key:item.key,questions:item.questions,values:inputs.map(input=>input.value)}});
    };section.append(send);panel.append(section);
   }
   if(reviewing){
    panel.append(element('p','Review this saved stage before approving publication to Outline.'));
    const comments={};
    for(const artifact of doc.artifacts){const details=element('details'),input=field('review:'+artifact.key,'Requested changes for '+artifact.key);input.maxLength=4000;comments[artifact.key]=input;details.append(element('summary',artifact.key+' · version '+artifact.version),element('pre',artifact.content),element('p','Requested changes'),input);panel.append(details);}
    for(const finding of doc.findings)panel.append(element('p',finding));
    if(doc.findings.length)panel.append(element('a','Resolve or waive validation findings in Documentation',{href:'#feature/'+project.id+'/documentation'}));
    const approve=element('button','Approve and publish to Outline',{type:'button'});approve.disabled=disabled||doc.findings.length>0;
    approve.onclick=()=>void runAction({label:'Approve documentation and publish to Outline',path:'gate',requiresVersion:true,expectedVersion:doc.version,body:{gate:doc.gate,decision:'approve'}});
    const revise=element('button','Request changes',{type:'button'});revise.disabled=disabled;revise.onclick=()=>{
     const values=Object.fromEntries(Object.entries(comments).filter(([,input])=>input.value.trim()).map(([key,input])=>[key,input.value]));
     if(!Object.keys(values).length){message.textContent='Add requested changes to at least one document.';return;}
     void runAction({label:'Request documentation changes',path:'gate',requiresVersion:true,expectedVersion:doc.version,body:{gate:doc.gate,decision:'request_changes',comments:values}});
    };panel.append(approve,revise);
   }else panel.append(element('p','Independent documentation work can continue while answers are pending.'));
  }

  executionToggle.onchange=()=>flowCommand(executionToggle.checked?'resume':'pause');

  function renderHistoryPage(items){
   // Decide visibility against the whole page before mounting any cards.
   for(const item of items){
    const previous=observedItems.get(item.activity_id);
    if(!previous||BigInt(previous.revision)<=BigInt(item.revision))observedItems.set(item.activity_id,item);
   }
   const latest=indexStoryOutput();
   pruneSuperseded(latest);
   for(const item of items)card(item,latest);
   updateStage();
  }

  function indexStoryOutput(){
   const newest=new Map();
   for(const item of observedItems.values()){
    if(!storyOutput(item))continue;
    const key=String(item.story_id||item.work_package_id),prior=newest.get(key);
    if(!prior||BigInt(item.revision)>BigInt(prior.revision))newest.set(key,item);
   }
   return id=>newest.get(String(id));
  }

  function pruneSuperseded(latest){
   for(const [id,existing] of cards){
    if(!supersededStoryCard(existing._activity,latest))continue;
    existing.remove();
    cards.delete(id);
   }
  }

  function card(item,pageLatest){

   const previous=observedItems.get(item.activity_id);if(previous&&BigInt(previous.revision)>BigInt(item.revision))return;
   observedItems.set(item.activity_id,item);
   if(!pageLatest)pruneSuperseded(indexStoryOutput());
   if(supersededStoryCard(item,pageLatest)||acknowledged(item)||(indicatorOnly(item)&&!pendingDecisions.some(a=>a.activity_id===item.activity_id&&!['resolved','superseded'].includes(a.status)))||(!protectedCard(item)&&!['active','queued'].includes(item.status)&&!item.preview&&!item.metrics?.document_review)){cards.get(item.activity_id)?.remove();cards.delete(item.activity_id);if(!pageLatest)updateStage();return;}

   let node=cards.get(item.activity_id);if(node&&BigInt(node.dataset.revision)>BigInt(item.revision))return;

   if(pageLatest&&node?._activity===item)return;
   if(!node){node=element('details',null,{class:'deskBlock','data-activity':item.activity_id});node.open=true;node.append(element('summary'),element('div',null,{class:'deskCardBody'}));const tail=streamLane.lastElementChild;const next=tail?.dataset.revision!==undefined&&BigInt(tail.dataset.revision)>=BigInt(item.revision)?null:[...streamLane.children].find(other=>other.dataset.revision!==undefined&&BigInt(other.dataset.revision)<BigInt(item.revision));cards.set(item.activity_id,node);streamLane.insertBefore(node,next||null);}

   node._activity=item;node.dataset.revision=item.revision;node.dataset.status=item.status;const running=['active','queued'].includes(item.status);node.querySelector('summary').replaceChildren(element('span',describe(item).title),element('span',running?(item.authoritative?item.status.replaceAll('_',' ').toUpperCase():toggle.checked?(item.metrics?.document_review?'REVIEWING DOCUMENTS':'STREAMING'):'LIVE VIEW OFF'):'UNREAD · '+item.status.replaceAll('_',' ').toUpperCase(),{class:'deskBadge'}));

   const previousPreview=node.querySelector('[data-preview]'),previousScroll=previousPreview?.scrollTop||0,followOutput=!previousPreview||previousPreview.scrollHeight-previousScroll-previousPreview.clientHeight<60;

   const existingFeedback=[...node.querySelectorAll('[data-action]')],activeEditor=document.activeElement,editorSelection=activeEditor?.tagName==='TEXTAREA'&&node.contains(activeEditor)?[activeEditor.selectionStart,activeEditor.selectionEnd]:null;const body=node.querySelector('.deskCardBody'),output=element('div',null,{class:'deskCardOutput'}),facts=element('dl',null,{class:'deskFacts'});const content=disclosure(item.activity_id+':content',item.story_id?'Story content & output':'Execution output',item.authoritative||running&&!questionsFor(item).length);output.append(content);content.append(element('p',describe(item).outcome,{'data-summary':''}));const preview=element('div',null,{'data-preview':''}),previewText=item.agent_id==='groom'?formatGroomingText(item.preview):item.preview||'';if(item.metrics?.document_review){
    const review=item.metrics.document_review,percent=review.total?Math.round(review.reviewed/review.total*100):0;
    const progress=element('progress',null,{max:String(Math.max(1,review.total)),value:String(review.reviewed),'aria-label':'Documents reviewed for story #'+item.story_id});
    preview.classList.add('deskDocumentReview');preview.append(element('strong',review.reviewed+' of '+review.total+' documents reviewed · '+percent+'%'),progress,element('p',review.phase==='ready'?'Document review complete. Preparing grooming.':review.phase==='failed'?item.summary:'Reviewing: '+review.current_document+(review.chunks>1?' · section '+Math.min(review.chunk+1,review.chunks)+' of '+review.chunks:'')));
   }else if(renderMarkdown&&item.content_kind!=='code'&&!item.preview?.trimStart().startsWith('```'))preview.innerHTML=renderMarkdown(previewText);else preview.append(element('pre',previewText||'Waiting for output…'));content.append(preview);

   for(const [label,value] of [['System',systemOf(item)],['Agent',item.agent_id],['Model',item.metrics?.model],['Scope',item.story_id?'Story #'+item.story_id:item.epic_id?'Epic #'+item.epic_id:'Project'],['Started',new Date(item.started_at).toLocaleString()],['Output',item.metrics?.output_tokens!=null?item.metrics.output_tokens+' tokens':null],['Speed',item.metrics?.tokens_per_second!=null?item.metrics.tokens_per_second.toFixed(1)+' tokens/s':null]])if(value!=null)facts.append(element('dt',label),element('dd',String(value)));const links=element('nav',null,{class:'deskRecordLinks','aria-label':'Related records'});

   for(const link of workLinks(item))links.append(element('a',link.label+' \u2197',{href:base+'open?kind='+link.kind+'&id='+encodeURIComponent(link.id),target:'_blank',rel:'noopener noreferrer',title:'Open '+link.label+' in OpenProject'}));

   if(item.authoritative)links.append(element('a','Open saved plan',{href:'#feature/'+project.id+'/work-packages/planning'}));

   links.append(element('a','Activity Log',{href:'#feature/'+project.id+'/activity-log',target:'_blank',rel:'noopener noreferrer',title:'Open full project activity history'}));output.prepend(links);



   for(const link of preview.querySelectorAll('a')){link.target='_blank';link.rel='noopener noreferrer';}

   for(const panel of existingFeedback)output.append(panel);body.replaceChildren(output,facts);if(editorSelection){activeEditor.focus({preventScroll:true});activeEditor.setSelectionRange(...editorSelection);}{const read=element('button','Remove',{type:'button','data-mark-read':'','aria-label':'Remove '+describe(item).title,title:'Remove this box. Work continues and new updates will appear again.'});read.onclick=event=>{event.preventDefault();event.stopPropagation();hideUpdates([item.activity_id]);};node.querySelector('summary').append(read);}if(running&&followOutput)preview.scrollTop=preview.scrollHeight;else if(previousScroll)preview.scrollTop=previousScroll;if(!pageLatest)updateStage();

  }

  function hideUpdates(ids){
   readState.hiddenUpdates||={};
   for(const id of ids){
    const node=cards.get(id);
    if(!node)continue;
    const item=node._activity;
    readState.hiddenUpdates[id]=displayVersion(item);
    if(canMarkRead(item)&&!item.authoritative)readState.activities[id]=String(item.revision);
    node.remove();
    cards.delete(id);
   }
   saveReadState();
   updateStage();
   updateOverview();
  }
  clearHistory.onclick=()=>{
   message.textContent='Visible updates cleared. Work continues.';
   hideUpdates([...cards.keys()]);
  };


  // Older output is fetched on demand. Active work and unanswered questions
  // are restored independently, even when they predate this history page.
  let historyCursor='';
  const older=element('button','Load older output',{type:'button',class:'deskOlder',hidden:''});
  streamLane.after(older);
  older.onclick=()=>loadUnreadHistory().catch(warn);
  async function loadUnreadHistory(){
   if(older.disabled)return;
   older.disabled=true;
   try{
    const page=await get('history?category=execution&limit=100'+(historyCursor?'&before='+encodeURIComponent(historyCursor):''));
    if(disposed)return;
    renderHistoryPage(page.items||[]);
    const next=page.next;
    older.hidden=!(next&&next!==historyCursor&&BigInt(next)>BigInt(readState.through)&&page.items?.length===100);
    if(!older.hidden)historyCursor=next;
    older.textContent='Load older output';
   }catch(error){
    older.hidden=false;
    older.textContent='Retry loading output';
    throw error;
   }finally{older.disabled=false;}
  }

  async function restoreQuestionCards(){

   for(const action of pendingDecisions){

    if(action.blocker_question_id){for(const story of action.story_ids||[]){if(loadedQuestionStories.has(story))continue;let before='';do{const page=await get('history?category=output&limit=100&story='+encodeURIComponent(story)+(before?'&before='+encodeURIComponent(before):''));for(const item of page.items||[]){
     if(!item?.activity_id)continue;
     const previous=observedItems.get(item.activity_id);
     if(!previous||BigInt(previous.revision)<BigInt(item.revision))observedItems.set(item.activity_id,item);
    }
    // The history API returns newest revisions first.
    if(latestStoryOutput(story))break;
    const next=page.next;before=next&&next!==before&&page.items?.length===100?next:'';}while(before);loadedQuestionStories.add(story);}action.activity_ids=(action.story_ids||[]).map(story=>latestStoryOutput(story)?.activity_id).filter(Boolean);if(action.activity_ids.length)action.activity_id=action.activity_ids[0];}

    const ids=[...new Set([action.activity_id,...action.activity_ids||[]])];

    for(const id of ids){if(observedItems.has(id))continue;const item=await get('activity?id='+encodeURIComponent(id));if(item?.activity_id)observedItems.set(id,item);}

    if(!ids.some(id=>observedItems.has(id)))observedItems.set(action.activity_id,{activity_id:action.activity_id,revision:String(action.revision||0),title:action.story_ids?.length?'Story #'+action.story_ids.join(', #')+' clarification':'Execution clarification',story_id:action.story_ids?.[0],status:'waiting',summary:action.context,preview:'',started_at:new Date().toISOString()});

   }

   for(const action of questionRecords){const ids=(action.story_ids||[]).map(story=>latestStoryOutput(story)?.activity_id).filter(Boolean);if(ids.length){action.activity_ids=ids;action.activity_id=ids[0];}}

  }

  async function jumpToQuestion(action,id=action.activity_id){
   delete readState.hiddenUpdates?.[id];
   delete readState.dismissed?.[id];
   delete readState.plans?.[id];
   readState.activities[id]='0';
   saveReadState();
   if(action.blocker_question_id)disclosureState.set(id+':question:'+action.blocker_question_id,true);
   if(observedItems.has(id))card(observedItems.get(id));
   await loadActions().catch(warn);
   selectPanel('stream');
   const node=cards.get(id);
   if(node){node.open=true;node.scrollIntoView({block:'nearest'});node.querySelector('summary').focus();}
  }


  const pendingFeedback=new Set(),syncChoices=new Set(),feedbackActivity=new Map();

  function renderQuestionFeedback(panel,a){

   const q=a.blocker,latest=q.answers?.at(-1);

   panel.setAttribute('data-question-tone',questionTone(q.id));

   const response=element('textarea',null,{'aria-label':'Your answer','data-response':'',placeholder:'Type your answer…'});response.value=drafts.get(a.id)??latest?.content.response??'';response.oninput=()=>drafts.set(a.id,response.value);

   let inlineStatus=false;const status=element('span',feedbackActivity.get(a.id)?.error||feedbackActivity.get(a.id)?.message||'',{role:'status',class:'deskQuestionProgress'});

   const actionButton=(label,kind)=>{const button=element('button',label,{type:'button','data-feedback-action':kind});button._idleLabel=label;if(pendingFeedback.has(a.id)&&feedbackActivity.get(a.id)?.kind===kind){button.textContent='Working…';button.setAttribute('aria-busy','true');}return button;};

   const paintButtons=()=>{for(const button of panel.querySelectorAll('button')){const busy=pendingFeedback.has(a.id)&&button.getAttribute('data-feedback-action')===feedbackActivity.get(a.id)?.kind;button.setAttribute('aria-busy',String(busy));button.textContent=busy?'Working…':button._idleLabel||button.textContent;button.disabled=pendingFeedback.has(a.id);}};

   const run=async(kind,work)=>{if(pendingFeedback.has(a.id))return;pendingFeedback.add(a.id);feedbackActivity.set(a.id,{kind});status.textContent='';paintButtons();try{await work();pendingFeedback.delete(a.id);feedbackActivity.set(a.id,{kind,message:kind==='ask'?'Answer ready.':''});await loadActions();}catch(error){pendingFeedback.delete(a.id);feedbackActivity.set(a.id,{kind,error:error.message});status.textContent=error.message;await loadActions().catch(()=>{});}finally{pendingFeedback.delete(a.id);paintButtons();}};



   if(q.reason)panel.append(element('p',q.reason,{class:'deskQuestionContext'}));
   if(globalThis.openBlockerResearch){
    const research=element('button','Deep Research & history',{type:'button'});
    research.onclick=()=>globalThis.openBlockerResearch(project.id,q);panel.append(research);
   }
   panel.append(response);

   const matches=matchingQuestions(q,questionRecords),sync=element('input',null,{type:'checkbox','data-sync-answer':''});sync.checked=syncChoices.has(a.id);sync.onchange=()=>{sync.checked?syncChoices.add(a.id):syncChoices.delete(a.id);};

   if(matches.length&&['open','partial'].includes(q.state)){const label=element('label','Apply to '+matches.length+' matching question'+(matches.length===1?'':'s')+' in other stories',{class:'deskSyncAnswer'});label.prepend(sync);panel.append(label);}

   const applyAnswer=async(target,content,basedOn)=>{const answer=await request(projectBase+'blockers/manual',{question_id:target.id,based_on_answer:basedOn,complete:true,content});await request(projectBase+'blockers/decide',{action:'approve',answers:[{id:answer.id,version:answer.version,scope:target.scope,reviewed:true}]});};

   const syncAnswer=async(content)=>{const fresh=await request(projectBase+'blockers'),current=matchingQuestions(q,(fresh.questions||[]).map(blocker=>({blocker}))),selected=new Set(matches.map(a=>a.blocker.id));for(const candidate of current)if(selected.has(candidate.blocker.id))await applyAnswer(candidate.blocker,content);};

   if(latest?.content.assumptions?.length){const assumptions=element('ul',null,{class:'deskAssumptions','aria-label':'Assumptions in this answer'});for(const text of latest.content.assumptions)assumptions.append(element('li',typeof text==='string'?text:JSON.stringify(text)));panel.append(assumptions);}

   if(['open','partial'].includes(q.state)){

    const use=actionButton('Use my answer','use'),ask=actionButton('Ask LLM','ask'),buttons=element('div',null,{class:'deskQuestionChoices'});

    use.onclick=()=>{if(!response.value.trim()){status.textContent='Enter an answer first.';response.focus();return;}const shouldSync=sync.checked;return run('use',async()=>{const content={response:response.value,evidence:latest?.content.evidence||[],assumptions:latest?.content.assumptions||[],uncertainties:latest?.content.uncertainties||[]};await applyAnswer(q,content,latest?.id);if(shouldSync)await syncAnswer(content);syncChoices.delete(a.id);drafts.delete(a.id);});};

    ask.onclick=()=>run('ask',async()=>{const result=await request(projectBase+'blockers/generate',{key:crypto.randomUUID(),explicit:true,ids:[q.id]});const answer=result.answers?.find(answer=>answer.question_id===q.id);if(!answer?.content?.response)throw Error('No answer was generated. The question may have changed; try again.');drafts.set(a.id,answer.content.response);response.value=answer.content.response;});buttons.append(use,ask,status);inlineStatus=true;panel.append(buttons);

   }else{

    response.readOnly=true;status.textContent=feedbackActivity.get(a.id)?.error||(q.state==='published'?'':'Applying your answer…');if(q.state==='published'&&matches.length){const copy=actionButton('Sync answer to '+matches.length+' matching questions','sync');copy.onclick=()=>run('sync',()=>syncAnswer(latest.content));panel.append(copy);}

    if(latest?.state==='approved'&&a.publications?.find(p=>p.answer_id===latest.id)?.state!=='published'){const retry=actionButton('Retry','retry');retry.onclick=()=>run('retry',()=>request(projectBase+'blockers/publish',{answer_id:latest.id}));panel.append(retry);}

   }

   if(!inlineStatus)panel.append(status);paintButtons();

  }

  function renderDecisionLinks(data){

   if(!data.length){actions.replaceChildren(element('p','All Caught Up!'));return;}
   actions.replaceChildren(element('h3','Decision queue · '+data.length));

   const groups=new Map();for(const a of data)for(const id of [...new Set([a.activity_id,...a.activity_ids||[]])].filter(id=>observedItems.has(id)&&(cards.has(id)||readState.hiddenUpdates?.[id]))){const item=observedItems.get(id),story=item.story_id||item.work_package_id,key=story?'story:'+story:'activity:'+id;let group=groups.get(key);if(!group){group={action:a,id,decisions:new Set()};groups.set(key,group);}group.decisions.add(a.blocker_question_id||a.id);}

   for(const group of groups.values()){const id=group.id,item=observedItems.get(id),label=item.story_id?'Story #'+item.story_id:item.work_package_id?'Work item #'+item.work_package_id:group.action.kind==='approval'?'Review':'Clarification',link=element('a',label+' · '+group.decisions.size+(group.action.question?' — '+group.action.question.slice(0,100):''),{href:'#execution-box-'+encodeURIComponent(id),'data-jump-activity':id,title:describe(item).title});link.onclick=event=>{event.preventDefault();void jumpToQuestion(group.action,id);};actions.append(link);}



  }

  async function refreshActions(){

   const focused=document.activeElement,focusedAction=focused?.closest('[data-action]')?.dataset.action,selection=focused?.tagName==='TEXTAREA'?[focused.selectionStart,focused.selectionEnd]:null;

   const [live,blockers]=await Promise.all([get('actions'),request(projectBase+'blockers')]);if(disposed)return;

   const allQuestions=(blockers.questions||[]).filter(q=>!['dismissed','superseded'].includes(q.state)).map(q=>{const story_ids=[...new Set([...(q.stories||[]).filter(s=>s.state!=='dismissed').map(s=>String(s.story_id)),q.scope?.story_id?String(q.scope.story_id):null].filter(Boolean))],activity_ids=[...observedItems.values()].filter(item=>story_ids.includes(String(item.story_id||item.work_package_id))).map(item=>item.activity_id);return {id:'story-question:'+q.id,activity_id:activity_ids[0]||'question:'+q.id,activity_ids,story_ids,question:q.question,context:q.reason,revision:q.revision,kind:'clarification',status:'open',supported:false,blocker_question_id:q.id,blocker:q,publications:blockers.publications||[]};});questionRecords=allQuestions;const extra=allQuestions.filter(a=>a.blocker.state!=='published'||a.blocker.stories?.some(s=>s.state==='active'));

   const data=[...live.filter(a=>!a.id.startsWith('bootstrap-question:')||!extra.some(q=>q.blocker_question_id===a.id.split(':')[1])),...extra];pendingDecisions=data;actionsLoaded=true;await restoreQuestionCards();renderHistoryPage([...observedItems.values()]);for(const id of drafts.keys())if(!data.some(a=>a.id===id))drafts.delete(id);for(const inline of feed.querySelectorAll('[data-inline-action],[data-action]'))inline.remove();

   views.querySelector('[data-panel=actions]').textContent='Pending Decisions ('+data.length+')';

   count.textContent=data.length+(data.length===1?' pending decision':' pending decisions')+(newCount?' · '+newCount+' new updates':'')+' · ';



   const renderedQuestionBoxes=new Set();

   for(const a of [...data,...questionRecords.filter(q=>q.blocker.state==='published'&&!data.some(a=>a.id===q.id))]){

    if(a.blocker_question_id){for(const id of [...new Set([a.activity_id,...a.activity_ids||[]])]){const box=cards.get(id);if(!box||renderedQuestionBoxes.has(id))continue;renderedQuestionBoxes.add(id);const questions=questionRecords.filter(q=>q.activity_id===id||q.activity_ids?.includes(id));for(const question of questions){const panel=disclosure(id+':question:'+question.blocker_question_id,question.question);panel.classList.add('deskFeedback');panel.setAttribute('data-action',question.id);const label=questionStatus(question.blocker),badge=element('span',label,{class:'deskQuestionState','data-question-state':label.toLowerCase().replaceAll(' ','-')});panel.querySelector('summary').append(badge);panel.setAttribute('data-question-status',badge.getAttribute('data-question-state'));renderQuestionFeedback(panel,question);box.querySelector('.deskCardOutput').append(panel);}}continue;}

    const article=element('article',null,{'data-action':a.id,class:'deskFeedback'}),question=element('h4',a.question),context=element('p',a.context),state=element('p',a.status.replaceAll('_',' ')),response=element('textarea',null,{'aria-label':'Response to '+a.question});response.value=drafts.get(a.id)||'';response.oninput=()=>drafts.set(a.id,response.value);response.disabled=a.status!=='open';article.append(question,context,state,response);

        if(a.artifact_id){const preview=element('button','Review version '+a.artifact_version,{type:'button'});preview.onclick=async()=>{try{const v=await get('artifact?id='+encodeURIComponent(a.artifact_id)+'&version='+a.artifact_version);const pre=element(v?.content_kind==='markdown'&&renderMarkdown?'div':'pre');if(v?.content_kind==='markdown'&&renderMarkdown)pre.innerHTML=renderMarkdown(v.preview);else pre.textContent=v?.preview||'Preview unavailable';article.append(pre);if(v){const full=element('a','Open reviewed snapshot',{href:base+'artifact-content?id='+encodeURIComponent(a.artifact_id)+'&version='+a.artifact_version,target:'_blank',rel:'noopener noreferrer'});article.append(full);for(const page of v.publications||[])article.append(element('a','Open latest Outline page: '+page.label,{href:base+'open?kind=outline_page&id='+encodeURIComponent(page.outline_id)+'&artifact='+encodeURIComponent(a.artifact_id)+'&version='+v.version,target:'_blank',rel:'noopener noreferrer'}));if(v.parent_version){const compare=element('button','Compare previous version',{type:'button'});compare.onclick=async()=>{try{const versions=await get('artifact-compare?id='+encodeURIComponent(a.artifact_id)+'&from='+v.parent_version+'&to='+v.version),panel=element('details');panel.open=true;panel.append(element('summary','Version '+versions.before.version+' → '+versions.after.version),element('h5','Before'),element('pre',versions.before.preview),element('h5','After'),element('pre',versions.after.preview));article.append(panel);}catch(e){warn(e);}};article.append(compare);}}}catch(e){warn(e);}};article.append(preview);}

    if(a.supported===false&&!a.blocker_question_id)article.append(element('p','The originating workflow has not connected this decision yet. Review it in the project work area.'));

    if(a.status==='failed'&&a.can_retry&&a.failed_command_id){const retry=element('button','Retry application',{type:'button'});retry.onclick=async()=>{retry.disabled=true;try{const r=await fetch(base+'retry-application',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:crypto.randomUUID(),failed_command_id:a.failed_command_id})});if(!r.ok)throw Error('This response cannot be retried safely. Review the authoritative project state.');message.textContent='Response saved. Waiting for the workflow to confirm application.';await loadActions();}catch(e){retry.disabled=false;warn(e);}};article.append(retry);}

    const kinds=a.blocker_question_id?[]:a.kind==='approval'?['approve','reject','request_changes','comment']:a.kind==='retry'?['retry','comment']:['answer','comment'];

    for(const kind of kinds){const b=element('button',({answer:'Submit answer',comment:'Add comment'})[kind]||kind.replaceAll('_',' '),{type:'button','data-command':kind});b.disabled=a.status!=='open'||a.supported===false;b.onclick=async()=>{b.disabled=true;response.disabled=true;try{

     const r=await fetch(base+'commands',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:crypto.randomUUID(),action_id:a.id,expected_revision:a.revision,kind,response:response.value})});if(!r.ok)throw Error('The response could not be submitted. Reload the decision and try again.');message.textContent=kind==='comment'?'Comment saved. The decision remains open.':'Response saved. Waiting for the workflow to confirm application.';if(kind==='comment'){response.value='';drafts.delete(a.id);}await loadActions();

    }catch(e){b.disabled=false;response.disabled=false;warn(e);}};article.append(b);}if(cards.has(a.activity_id)||!readState.hiddenUpdates?.[a.activity_id])(cards.get(a.activity_id)?.querySelector('.deskCardOutput')||streamLane).append(article);if(focusedAction===a.id&&selection){response.focus({preventScroll:true});response.setSelectionRange(...selection);}

   }

   renderDecisionLinks(data);

   if(focusedAction){const field=[...feed.querySelectorAll('[data-action]')].find(panel=>panel.dataset.action===focusedAction)?.querySelector('textarea');if(field&&selection){field.focus({preventScroll:true});field.setSelectionRange(...selection);}}

  }

  async function refreshActivity(id,generation=streamGeneration){const item=await get('activity?id='+encodeURIComponent(id));if(item&&!disposed&&generation===streamGeneration){card(item);updateOverview([item]);}}

  // Keep the existing four-second activity cadence. Each story spans nine updates.
  const snapshot=await request(projectBase+'snapshots');
  if(disposed)return;
  const stories=snapshot.items.filter(x=>x.type==='User Story'&&x.description).slice(0,3);
  const sections=['User story','Business rationale','Acceptance criteria','Dependencies','Technical considerations'];
  let automaticTop=0,step=0,storyIndex=0,words=[],cursor=0,output,wordTimer,active,ready=false;
  function streamWord(){
   if(disposed||!root.isConnected||!toggle.checked||cursor>=words.length)return;
   if(document.hidden){wordTimer=setTimeout(streamWord,200);return;}
   const follow=output && output.scrollHeight-output.scrollTop-output.clientHeight<5;
   const token=words[cursor++];
   active.preview+=token;
   if(!output){wordTimer=setTimeout(streamWord,130);return;}
   if(renderMarkdown)output.innerHTML=renderMarkdown(active.preview);
   else output.textContent=active.preview;
   if(follow){
    output.scrollTop=output.scrollHeight;
    if(Math.abs(feed.scrollTop-automaticTop)<3){
     const overflow=output.getBoundingClientRect().bottom-Math.min(innerHeight,feed.getBoundingClientRect().bottom);
     if(overflow>0){feed.scrollTop+=overflow+8;automaticTop=feed.scrollTop;}
    }
   }
   const delay=/[.!?]\s*$/.test(token)?240:/[,;:]\s*$/.test(token)?155:30000/words.length-22+Math.random()*30;
   wordTimer=setTimeout(streamWord,delay);
  }
  function tick(){
   if(disposed||!root.isConnected||!toggle.checked||document.hidden||!ready)return;
   if(step===9){
    if(cursor<words.length)return;
    storyIndex=(storyIndex+1)%stories.length;
    step=0;
   }
   const story=stories[storyIndex];
   const scroll=step&&output?output.scrollTop:0;
   const feedTop=feed.scrollTop;
   const auto=Math.abs(feedTop-automaticTop)<3;
   if(!step){
    clearTimeout(wordTimer);
    for(const n of cards.values())n.remove();
    cards.clear();observedItems.clear();
    const text=story.description.split(/^### /m).filter(part=>sections.includes(part.split('\n')[0].trim()))
     .map(part=>'### '+part.split(/^## |^<!--/m)[0].trim()).join('\n\n');
    words=(text||story.description).match(/\S+\s*/g)||[];
    cursor=5;
   }
   const now=new Date().toISOString();
   const title=['Review requirements','Check dependencies','Validate acceptance criteria'][Math.floor(step/3)];
   const previous=active;
   const activeBeforeStart=active;
   active={activity_id:'demo-'+step,revision:String(step+1),status:'active',title,
    activity_label:story.title,summary:title,preview:step?previous.preview:words.slice(0,cursor).join(''),
    content_kind:'markdown',story_id:story.id,agent_id:'Runner',started_at:now,updated_at:now,metrics:{}};
   const batch=[active];
   if(step)batch.push({...previous,work_package_id:story.id,story_id:null,status:'completed',activity_label:previous.title,
    summary:story.title,preview:story.title,updated_at:now});
   summary={...summary,operations:{active:1},flow:{stages:stories.map((s,i)=>({
    id:String(s.id),href:"#feature/"+project.id+"/work-packages/tracker/"+s.id,
    detail:(i<storyIndex?3:i>storyIndex?0:Math.floor(step/3))+' / 3',label:s.title,title:s.title,
    state:i>storyIndex?'pending':i<storyIndex?'completed':'in_progress'
   }))}};
   renderSummary();renderHistoryPage(batch);updateOverview(batch);
   output=cards.get(active.activity_id)?.querySelector('[data-preview]');
   if(output)output.scrollTop=scroll;
   feed.scrollTop=auto&&!step?0:feedTop;
   if(auto)automaticTop=feed.scrollTop;
   if(!activeBeforeStart && output && new URLSearchParams(location.search).get('focus')==='story'){
    const preview=output;
    requestAnimationFrame(()=>{
     if(preview.isConnected && preview.getBoundingClientRect().top>innerHeight*0.6)
      preview.scrollIntoView({block:'center',behavior:'instant'});
    });
   }
   if(!step)streamWord();
   step++;
  }
  function connect(){
   source?.close();
   if(!toggle.checked||disposed)return;
   signal.textContent='LIVE TELEMETRY';signal.dataset.connected='true';
   const timer=setInterval(tick,4000);
   source={close:()=>{clearInterval(timer);clearTimeout(wordTimer);}};
   if(ready){if(active)streamWord();else tick();}
  }

  feed.onscroll=()=>{following=feed.scrollTop<60||Math.abs(feed.scrollTop-automaticTop)<3;jump.hidden=following;};jump.onclick=()=>{following=true;newCount=0;jump.hidden=true;automaticTop=feed.scrollTop=0;};

  toggle.onchange=()=>{localStorage.setItem(liveKey,String(toggle.checked));signal.textContent=toggle.checked?'CONNECTING':'LIVE VIEW OFF';signal.dataset.connected='false';connect();updateStage();updateOverview();};

  const indicatorPoll=setInterval(()=>{if(!disposed&&!document.hidden&&root.isConnected)updateOverview();},1000);

  function pollDesk(){
   if(disposed)return;
   if(!root.isConnected){cleanup();return;}
   if(document.hidden)return;
   if(!pendingControl)loadExecutionControl().catch(error=>{executionLabel.title=error.message;warn(error);});
   loadSummary().catch(warn);
   loadActions().catch(warn);
  }
  const poll=null;
  document.addEventListener('visibilitychange',pollDesk);

  cleanup=()=>{disposed=true;reads.abort();document.removeEventListener('visibilitychange',pollDesk);clearInterval(indicatorPoll);clearInterval(poll);clearTimeout(reconnectTimer);source?.close();document.removeEventListener('fullscreenchange',syncFullscreen);if(document.fullscreenElement===root)document.exitFullscreen().catch(()=>{});};

  void loadExecutionControl().catch(error=>{executionLabel.title=error.message;warn(error);});
  connect();
  async function loadInitialDesk(){await Promise.allSettled([loadActions().catch(warn),loadUnreadHistory().catch(warn),loadSummary().catch(error=>{if(disposed)return;outcomeTotals.replaceChildren(element('p','Project totals could not be loaded.'),element('button','Retry',{type:'button','data-retry-summary':''}));outcomeTotals.querySelector('button').onclick=()=>loadSummary().catch(warn);warn(error);})]);}
  await loadInitialDesk();ready=true;tick();

 };

})();


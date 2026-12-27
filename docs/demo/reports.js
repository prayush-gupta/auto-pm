/* Auto-PM reporting shell. Superset owns chart controls, styles and dashboard layout. */
(()=>{'use strict';
 const pendingOperations=new Map();
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 async function render({host,projectId,create=false,onCreated}){
  const base='/api/features/'+projectId+'/reports';let selected,detail,prepared,publicationId,summary,busy=false,view='report';
  host.innerHTML='<section class="reports"><div class="reportsToolbar"><label>Saved dashboards<select data-report-list><option>Loading…</option></select></label><button data-new>New dashboard</button><button data-sync>Sync data</button><button data-mappings>Tracker fields</button><span data-freshness role="status"></span></div><details data-coverage><summary>Sync details</summary><div data-coverage-body></div></details><p data-message role="status"></p><div data-report-body></div></section>';
  const q=s=>host.querySelector(s),message=text=>{const node=q('[data-message]');if(node)node.textContent=text;};
  async function api(path='',body){
   const mutating=body&&(/\/(?:create|sync|daily|mutate|prepare|chat)$/.test(path));
   const signature=base+path+JSON.stringify(body);
   if(mutating&&!body.operationId){
    const operationId=pendingOperations.get(signature)||crypto.randomUUID();
    pendingOperations.set(signature,operationId);body={...body,operationId};
   }
   const r=await fetch(base+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
   const data=await r.json();
   if(!r.ok&&data.code==='REPORTING_OPERATION_EXPIRED')pendingOperations.delete(signature);
   if(!r.ok)throw Error((data.error||'Reporting request failed')+(data.operationId?' (operation '+data.operationId+')':''));
   if(mutating)pendingOperations.delete(signature);
   return data;
  }
  const run=fn=>async()=>{if(busy)return;busy=true;host.querySelectorAll('button,select').forEach(e=>{if(!e.disabled){e.dataset.reportBusy='1';e.disabled=true;}});try{message('Working…');host.setAttribute('aria-busy','true');await fn();if(q('[data-message]')?.textContent==='Working…')message('');}catch(e){message(e.message);}finally{busy=false;host.removeAttribute('aria-busy');host.querySelectorAll('[data-report-busy]').forEach(e=>{if(e.dataset.reportBusy==='1')e.disabled=false;delete e.dataset.reportBusy;});}};
  const command=(action,extra={})=>api('/'+selected+'/mutate',{action,revision:detail.revision,token:detail.token,...extra});
  async function refresh(){
   summary=await api();
   q('.reportsToolbar').hidden=false;q('[data-coverage]').hidden=false;
   q('[data-report-list]').innerHTML='<option value="">Choose dashboard</option>'+summary.reports.map(r=>'<option value="'+r.id+'"'+(r.id===selected?' selected':'')+'>'+esc(r.title)+'</option>').join('');const d=summary.data;const metric=d.metrics;q('[data-coverage-body]').textContent=[...(d.mapping?.warnings||[]),...Object.entries(d.mapping?.sources||{}).map(([name,n])=>name+' · '+n),metric&&d.mapping?.types?('Eligible terminal Tasks: '+metric.closed+' closed / '+metric.total+' total; estimates '+metric.estimated+'/'+metric.total+'; weighted completion '+(metric.completion===null?'unavailable':metric.completion.toFixed(1)+'%')):d.refreshed_at?'Tracker metrics unavailable':'Sync to discover available data',d.mapping?.risk==='unavailable'?'Risk mapping unavailable':'Risk mapping configured',(d.undated?.length||0)+' undated work items (available separately using the undated field)'].join(' · ');q('[data-freshness]').textContent=d.refreshed_at?'Data: '+new Date(d.refreshed_at).toLocaleString()+(d.error?' · Stale: '+d.error:''):'No data synced';q('[data-coverage]').open=!!d.mapping?.warnings?.length;if(!create&&!selected&&summary.reports.length===1)selected=summary.reports[0].id;q('[data-report-list]').value=selected||'';await open();}
  async function open(){
   q('[data-report-list]').value=selected||'';
   const target=q('[data-report-body]');
   if(!selected){
    target.innerHTML='<div class="rsCreate"><div><h3>New dashboard</h3><p>Sync this feature and open a blank dashboard in Apache Superset.</p><form data-create><label>Dashboard name<input data-title maxlength="160" required placeholder="Weekly delivery review"></label><button data-start class="rsPrimary">Sync and create</button></form></div><div><h4>Available datasets</h4><p><b>integration_activity</b><br>Feature records, execution, planning, research, design and documents</p><p><b>work_items</b><br>Work packages from a connected OpenProject tracker</p></div></div>';
    q('[data-create]').onsubmit=event=>{
     event.preventDefault();
     const title=q('[data-title]').value.trim();
     if(!title){message('Enter a dashboard name.');return;}
     void run(async()=>{
      message('Syncing feature records…');
      const synced=await api('/sync',{});
      if(synced.state==='running')throw Error('A sync is already running. Wait for it to finish, then retry.');
      if(synced.state==='stale')throw Error(synced.error||'Sync failed');
      message('Creating dashboard…');
      const r=await api('/create',{title});selected=r.id;view='report';create=false;onCreated?.();
      await refresh();message('');
     })();
    };
    return;
   }
   detail=await api('/'+selected);prepared=null;publicationId=null;
   target.innerHTML='<nav class="subtabs" aria-label="Report views"><button data-view="report">Design</button><button data-view="slides">Slides & export</button><button data-view="import">Import</button><button data-view="history">Version history</button></nav><div data-report-content></div>';
   target.querySelectorAll('[data-view]').forEach(b=>b.onclick=run(async()=>{view=b.dataset.view;detail=await api('/'+selected);await draw();}));await draw();
  }
  async function draw(){
   const area=q('[data-report-content]');host.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-current',String(b.dataset.view===view)));
   if(view==='report'){
    area.innerHTML='<div class="reportCanvasHeader"><div><h2>'+esc(detail.title||'Untitled report')+'</h2></div><button data-reload>Reload</button></div>'+(detail.design.charts.length===0&&!Object.values(detail.design.layout).some(n=>n?.type==='MARKDOWN')?'<div class="reportGettingStarted"><strong>Add your first chart</strong><span>Choose Create a new chart, then select integration_activity or work_items.</span><button data-import-empty>Import an existing design</button></div>':'')+'<div class="reportCanvasFrame"><div class="reportEngineStatus" data-engine-status role="status">Loading report builder…</div><iframe class="reportsEngine" title="Dashboard editor" src="'+base+'/engine/superset/dashboard/'+detail.engine_id+'/?edit=true"></iframe></div><div class="reportSupportingTools"><details class="reportTool"><summary>Edit with chat</summary><p>Describe a change to the saved report. Save any edits in the builder first.</p><form data-chat class="reportsChat"><label>What would you like to change?<textarea data-prompt maxlength="8000" required placeholder="Add a chart counting tasks by status"></textarea></label><button>Apply edit</button></form></details><details class="reportTool" data-design-tools><summary>Save a checkpoint or recover a design</summary><p>Checkpoints preserve a saved design. Restoring uses the latest project data.</p><div class="reportsActions"><label>Checkpoint name<input data-checkpoint-name maxlength="160" placeholder="For example: Weekly leadership report"></label><button data-checkpoint>Save checkpoint</button><button data-undo>Recover previous design</button><button data-clear class="reportDanger">Clear working design</button></div></details></div>';
    const frame=q('.reportsEngine');frame.onload=()=>{const status=q('[data-engine-status]');if(!status)return;try{const doc=frame.contentDocument,text=doc?.body?.textContent||'';if(/Operation requires a scoped managed authorization route|Project membership required|Authoritative access service unavailable|Sign in required/.test(text)){status.textContent='The builder could not open. '+text.slice(0,400);return;}}catch{}status.hidden=true;};
    if(q('[data-import-empty]'))q('[data-import-empty]').onclick=run(async()=>{view='import';await draw();});
    q('[data-reload]').onclick=run(open);
    q('[data-checkpoint]').onclick=run(async()=>{await command('checkpoint',{name:q('[data-checkpoint-name]').value});await open();});
    q('[data-clear]').onclick=run(async()=>{if(!window.confirm('Clear the working design? You can recover the previous design. Saved checkpoints are kept.'))return;await command('clear');await open();});q('[data-undo]').onclick=run(async()=>{await command('undo');await open();});
    q('[data-chat]').onsubmit=e=>{e.preventDefault();void run(async()=>{await api('/'+selected+'/chat',{prompt:q('[data-prompt]').value,token:detail.token,revision:detail.revision});await open();})()};
   }else if(view==='history'){
    const history=await api('/'+selected+'/history');area.innerHTML='<h2>Version history</h2><p>Restoring uses current project data. Clearing and refreshing do not remove checkpoints.</p>'+(history.length?'<ol>'+history.map(c=>'<li><strong>'+esc(c.name)+'</strong> · '+esc(new Date(c.created_at).toLocaleString())+' · '+esc(c.author)+' <button data-restore="'+c.id+'">Restore design</button></li>').join('')+'</ol>':'<p>No checkpoints yet. Save one explicitly from the report editor.</p>');area.querySelectorAll('[data-restore]').forEach(b=>b.onclick=run(async()=>{await command('restore',{checkpointId:b.dataset.restore});await open();}));
   }else if(view==='import'){
    const response=await fetch('/api/features?reporting=1'),all=await response.json();if(!response.ok)throw Error('Project list unavailable');const projects=Array.isArray(all)?all:all.projects||[];
    area.innerHTML='<h2>Import from another feature</h2><p>Copies design, styles, layout and slide plan into this report. Filters are cleared for destination selection. Source data and checkpoint history stay in the source feature.</p><label>Source feature<select data-source-project><option value="">Choose feature</option>'+projects.filter(p=>p.id!==projectId).map(p=>'<option value="'+p.id+'">'+esc(p.name)+'</option>').join('')+'</select></label><label>Source design<select data-source-report disabled><option>Choose a project first</option></select></label><label>Checkpoint<select data-source-checkpoint disabled><option value="">Current saved design</option></select></label><button data-import disabled>Import and rebind</button>';
    const request=async path=>{const r=await fetch(path),data=await r.json();if(!r.ok)throw Error(data.error||'Source unavailable');return data;};
    q('[data-source-project]').onchange=run(async()=>{const p=q('[data-source-project]').value;q('[data-source-report]').innerHTML='<option value="">Choose report</option>';q('[data-source-report]').disabled=true;q('[data-source-report]').dataset.reportBusy='0';q('[data-source-checkpoint]').innerHTML='<option value="">Current saved design</option>';q('[data-source-checkpoint]').disabled=true;q('[data-source-checkpoint]').dataset.reportBusy='0';q('[data-import]').disabled=true;q('[data-import]').dataset.reportBusy='0';if(!p)return;const data=await request('/api/features/'+p+'/reports');q('[data-source-report]').innerHTML='<option value="">Choose report</option>'+data.reports.map(r=>'<option value="'+r.id+'">'+esc(r.title)+'</option>').join('');q('[data-source-report]').disabled=false;q('[data-source-report]').dataset.reportBusy='0';q('[data-import]').disabled=true;q('[data-import]').dataset.reportBusy='0';if(!data.reports.length)message('No saved reports in this project.');});
    q('[data-source-report]').onchange=run(async()=>{const p=q('[data-source-project]').value,r=q('[data-source-report]').value;q('[data-import]').disabled=true;q('[data-import]').dataset.reportBusy='0';q('[data-source-checkpoint]').disabled=true;q('[data-source-checkpoint]').dataset.reportBusy='0';q('[data-source-checkpoint]').innerHTML='<option value="">Current saved design</option>';if(!r)return;const history=await request('/api/features/'+p+'/reports/'+r+'/history');q('[data-source-checkpoint]').innerHTML='<option value="">Current saved design</option>'+history.map(c=>'<option value="'+c.id+'">'+esc(c.name)+'</option>').join('');q('[data-source-checkpoint]').disabled=false;q('[data-import]').disabled=false;});
    q('[data-import]').onclick=run(async()=>{await command('import',{sourceProject:q('[data-source-project]').value,sourceReport:q('[data-source-report]').value,checkpointId:q('[data-source-checkpoint]').value||undefined});view='report';await open();});
   }else await slides(area);
  }
  async function slides(area){
   let plan=structuredClone(detail.plan);const charts=[...detail.design.charts,...Object.entries(detail.design.layout).filter(([,n])=>n?.type==='MARKDOWN').map(([key,n])=>({key,name:String(n.meta?.code||'Text').slice(0,60)}))];
   function paint(){
    const assigned=new Set(plan.slides.flatMap(s=>s.items));
    area.innerHTML='<h2>Preview & export</h2><p>Arrange saved report items into slides, preview the presentation, then download PowerPoint or publish to Outline.</p><div class="reportsActions"><button data-propose>Auto-arrange slides</button><button data-add-slide>Add slide</button><label>Theme<select data-theme><option value="light">Light</option><option value="dark">Dark</option></select></label><button data-save-plan>Save slide plan</button><button data-prepare>Preview presentation</button></div><p>Unassigned items: '+(charts.filter(c=>!assigned.has(c.key)).map(c=>esc(c.name)).join(', ')||'None')+'</p><ol class="reportSlidePlan">'+plan.slides.map((s,i)=>'<li draggable="true" data-slide="'+i+'"><div><strong>Slide '+(i+1)+'</strong> <label><input type="checkbox" data-included '+(s.included!==false?'checked':'')+'> Include</label><button data-up>↑</button><button data-down>↓</button><button data-remove>Remove slide</button></div><label>Layout<select data-layout>'+['full','two-column','kpi-summary','commentary','continuation'].map(l=>'<option'+(s.layout===l?' selected':'')+'>'+l+'</option>').join('')+'</select></label><fieldset><legend>Report items (combine or split by moving selections)</legend>'+charts.map(c=>'<label><input type="checkbox" data-item="'+esc(c.key)+'" '+(s.items.includes(c.key)?'checked':'')+'>'+esc(c.name)+'</label>').join('')+'</fieldset><label>Commentary<textarea data-commentary maxlength="4000">'+esc(s.commentary)+'</textarea></label></li>').join('')+'</ol><div data-previews></div>';
    q('[data-theme]').value=plan.theme;q('[data-theme]').onchange=e=>{plan.theme=e.target.value;};
    q('[data-propose]').onclick=run(async()=>{await command('propose-plan');await open();});q('[data-add-slide]').onclick=()=>{plan.slides.push({id:crypto.randomUUID(),layout:'full',items:[],commentary:'',included:true});paint();};
    area.querySelectorAll('[data-slide]').forEach(el=>{const index=Number(el.dataset.slide),s=plan.slides[index];
     el.querySelector('[data-layout]').onchange=e=>s.layout=e.target.value;el.querySelector('[data-included]').onchange=e=>s.included=e.target.checked;el.querySelector('[data-commentary]').oninput=e=>s.commentary=e.target.value;
     el.querySelectorAll('[data-item]').forEach(box=>box.onchange=()=>{s.items=[...el.querySelectorAll('[data-item]:checked')].map(b=>b.dataset.item);});
     el.querySelector('[data-up]').onclick=()=>{if(index>0){[plan.slides[index-1],plan.slides[index]]=[s,plan.slides[index-1]];paint();}};el.querySelector('[data-down]').onclick=()=>{if(index<plan.slides.length-1){[plan.slides[index+1],plan.slides[index]]=[s,plan.slides[index+1]];paint();}};el.querySelector('[data-remove]').onclick=()=>{plan.slides.splice(index,1);paint();};
     el.ondragstart=e=>{e.dataTransfer.setData('text/plain',String(index));};el.ondragover=e=>e.preventDefault();el.ondrop=e=>{e.preventDefault();const from=Number(e.dataTransfer.getData('text/plain'));if(Number.isInteger(from)&&from>=0&&from<plan.slides.length){const [moved]=plan.slides.splice(from,1);plan.slides.splice(index,0,moved);paint();}};
    });
    q('[data-save-plan]').onclick=run(async()=>{await command('plan',{plan});await open();});
    q('[data-prepare]').onclick=run(async()=>{
     if(!plan.slides.some(s=>s.included!==false&&(s.items.length||s.commentary?.trim())))throw Error('Add report items to an included slide, or use Auto-arrange slides first.');
     message('Rendering presentation previews…');
     await command('plan',{plan});detail=await api('/'+selected);prepared=await api('/'+selected+'/prepare',{token:detail.token,revision:detail.revision});publicationId=crypto.randomUUID();
     message('Presentation ready. Download PowerPoint or publish the previewed report below.');q('[data-previews]').innerHTML='<h3>Rendered PowerPoint previews</h3><p>These previews are rendered from the downloadable PPTX. Data or design changes require preparing again.</p>'+Array.from({length:prepared.slideCount},(_,i)=>'<img class="reportSlidePreview" alt="Slide '+(i+1)+'" src="'+base+'/'+selected+'/preview?job='+prepared.id+'&slide='+i+'">').join('')+'<a data-download href="'+base+'/'+selected+'/download?job='+prepared.id+'">Download PPTX</a> <button data-publish>Publish report to Outline</button>';
     q('[data-publish]').onclick=run(async()=>{const result=await api('/'+selected+'/publish',{jobId:prepared.id,operationId:publicationId});message('Published static report to Outline: '+(result.documentId||result.document_id));});
    });
   }paint();
  }
  q('[data-mappings]').onclick=run(async()=>{
   const m=summary.data.mapping||{},policy=summary.data.policy||m.policy||{},area=q('[data-report-body]');
   area.innerHTML='<h2>Tracker mappings</h2><p>Completion uses terminal Tasks only. No cancellation label or risk mapping is inferred.</p><fieldset data-task-types><legend>Task types</legend>'+(m.types||[]).map(t=>'<label><input type="checkbox" value="'+t.id+'" '+((policy.taskTypeIds||(m.types||[]).filter(t=>t.name.toLowerCase()==='task').map(t=>t.id)).includes(t.id)?'checked':'')+'>'+esc(t.name)+'</label>').join('')+'</fieldset><fieldset data-excluded-status><legend>Explicitly exclude statuses from eligible Tasks</legend>'+(m.statuses||[]).map(s=>'<label><input type="checkbox" value="'+s.id+'" '+((policy.excludedStatusIds||[]).includes(s.id)?'checked':'')+'>'+esc(s.name)+(s.isClosed?' (closed)':'')+'</label>').join('')+'</fieldset><label>Risk type<select data-risk-type><option value="">Unavailable</option>'+(m.types||[]).map(t=>'<option value="'+t.id+'" '+(policy.riskTypeId===t.id?'selected':'')+'>'+esc(t.name)+'</option>').join('')+'</select></label>'+['probability','impact','owner','mitigation'].map(k=>'<label>Risk '+k+'<select data-risk-field="'+k+'"><option value="">Unavailable</option>'+(m.customFields||[]).map(f=>'<option '+(policy.riskFields?.[k]===f?'selected':'')+'>'+esc(f)+'</option>').join('')+'</select></label>').join('')+'<button data-save-mappings>Save mappings and sync</button><button data-back>Back</button>';
   q('[data-back]').onclick=run(open);q('[data-save-mappings]').onclick=run(async()=>{await api('/settings',{policy:{taskTypeIds:[...area.querySelectorAll('[data-task-types] input:checked')].map(e=>Number(e.value)),excludedStatusIds:[...area.querySelectorAll('[data-excluded-status] input:checked')].map(e=>Number(e.value)),riskTypeId:Number(q('[data-risk-type]').value)||null,riskFields:Object.fromEntries([...area.querySelectorAll('[data-risk-field]')].map(e=>[e.dataset.riskField,e.value||null]))}});await api('/daily',{});await refresh();});
  });
  q('[data-report-list]').onchange=run(async()=>{selected=q('[data-report-list]').value;view='report';await open();});q('[data-new]').onclick=run(async()=>{selected=null;create=true;await open();});q('[data-sync]').onclick=run(async()=>{const result=await api('/sync',{});await refresh();if(result.state==='stale')throw Error(result.error);});
  busy=true;host.querySelectorAll('.reportsToolbar button,.reportsToolbar select').forEach(e=>e.disabled=true);
  try{
   if(create){
    q('.reportsToolbar').hidden=true;


    q('[data-coverage]').hidden=true;

    await open();
   }else await refresh();
  }catch(e){message(e.message);q('[data-report-body]').innerHTML='<div class="reportsBlank"><h2>Reports could not load</h2><p>Try loading again. Your saved reports have not been changed.</p><button data-retry>Try again</button></div>';q('[data-retry]').onclick=()=>render({host,projectId});}finally{busy=false;host.querySelectorAll('.reportsToolbar button,.reportsToolbar select').forEach(e=>e.disabled=false);host.dataset.reportingReady='true';}
 }
 async function settings(area,api,projectId,featureId){
  area.innerHTML='<section class="prefCard rsSettings"><h3>Reporting</h3><p>Explore source records and build dashboards in Apache Superset.</p><a>Open reports</a></section>';
  const panel=area.firstChild;
  panel.querySelector('a').href='#reports'+(featureId?'/'+featureId:projectId?'/project/'+projectId:'');
  if(!projectId||featureId)return;
  try{
   const project=(await api('/api/projects')).find(p=>p.projectId===projectId);
   if(!project)throw Error('Project unavailable');
   panel.insertAdjacentHTML('beforeend','<form><label>Flag features after this many days without updates<input required type="number" min="1" max="365"></label><button>Save reporting settings</button><p role="status"></p></form>');
   const form=panel.querySelector('form'),input=form.querySelector('input'),button=form.querySelector('button');
   input.value=project.idleDays??14;
   input.disabled=button.disabled=!project.canManage||!!project.archivedAt;
   form.onsubmit=async event=>{
    event.preventDefault();
    button.disabled=true;
    const status=form.querySelector('p');
    try{
     await api('/api/projects/'+projectId+'/reporting-settings',{idleDays:input.valueAsNumber});
     status.textContent='Reporting settings saved.';
    }catch(error){status.textContent=error.message;}
    finally{button.disabled=false;}
   };
  }catch(error){panel.append(error.message);}
 }
 const number=n=>n.toLocaleString();
 const colors=['#385bd6','#008879','#d38122','#885ac4','#c74c70','#267caa','#626e81','#9e6542','#547824'];
 const day=d=>new Date(d).toLocaleDateString(undefined,{month:'short',day:'numeric'});
 const label=v=>v||'Unspecified';
 const option=(id,title)=>'<option value="'+esc(id)+'">'+esc(title)+'</option>';
 const icon=path=>'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
 const bars=icon('M4 20V10h3v10zM11 20V4h3v16zM18 20v-7h3v7z');
 const line=icon('M3 19V4M3 19h18M6 14l5-6 4 3 6-7');
 const download=icon('M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5');
 function csv(entries){
  const quote=v=>'"'+String(v??'').replace(/^(?=\s*[=+@-])/,"'").replaceAll('"','""')+'"';
  const content=[['Project','Feature','Source','Type','Record','State','Timestamp','Reference'],...entries.map(r=>[r.project,r.feature,r.source,r.record_type,r.label,r.state,r.recorded_at,r.reference])].map(row=>row.map(quote).join(',')).join('\r\n');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'}));
  a.download='report-records.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
 }
 function groups(rows,key){
  const counts=new Map();
  for(const row of rows){
   const value=label(row[key]);
   counts.set(value,(counts.get(value)||0)+1);
  }
  return [...counts].sort((a,b)=>b[1]-a[1]);
 }
 function trend(records,days){
  const dates=[],counts=new Map();
  for(let i=days-1;i>=0;i--){
   const d=new Date();d.setHours(0,0,0,0);d.setDate(d.getDate()-i);
   dates.push(d);counts.set(+d,0);
  }
  for(const r of records){
   if(!r.recorded_at)continue;
   const d=new Date(r.recorded_at).setHours(0,0,0,0);
   if(counts.has(d))counts.set(d,counts.get(d)+1);
  }
  return dates.map(d=>[day(d),counts.get(+d)]);
 }
 function plot(entries,mode){
  const peak=Math.max(1,...entries.map(e=>e[1]));
  if(mode==='rank')return '<div class="rsRank">'+entries.map(([key,n],i)=>'<div><span>'+esc(key)+'</span><progress max="'+peak+'" value="'+n+'"></progress><b>'+number(n)+'</b></div>').join('')+'</div>';
  const dx=640/entries.length,top=Math.ceil(peak/4)*4;
  const x=i=>52+(i+.5)*dx,y=v=>210-v/top*180;
  const dots=entries.map(([,n],i)=>x(i)+','+y(n)).join(' ');
  let body=Array.from({length:5},(_,i)=>'<text x="42" y="'+(214-i*45)+'" text-anchor="end">'+number(top*i/4)+'</text><path d="M52 '+(210-i*45)+'h640" stroke="#e3e8f0" stroke-dasharray="4 4"/>').join('');
  if(mode==='line')body+='<polygon points="'+x(0)+',210 '+dots+' '+x(entries.length-1)+',210" fill="#4266d8" opacity=".09"/><polyline points="'+dots+'" fill="none" stroke="#385bd6" stroke-width="3" stroke-linejoin="round"/>';
  entries.forEach(([name,n],i)=>{
   const title=esc(name)+' · '+number(n);
   body+='<g><title>'+title+'</title><rect x="'+(x(i)-dx/2)+'" y="12" width="'+dx+'" height="200" fill="transparent"/>';
   body+=mode==='line'?'<circle cx="'+x(i)+'" cy="'+y(n)+'" r="4" fill="white" stroke="#385bd6" stroke-width="2"/>':'<rect x="'+(x(i)-dx*.3)+'" width="'+dx*.6+'" y="'+y(n)+'" height="'+(210-y(n))+'" rx="4" fill="#385bd6"/>';
   if(entries.length<=8||i%5===0||i===entries.length-1)body+='<text x="'+x(i)+'" y="235" text-anchor="middle">'+esc(name)+'</text>';
   if(entries.length<=8&&n)body+='<text x="'+x(i)+'" y="'+(y(n)-10)+'" text-anchor="middle">'+number(n)+'</text>';
   body+='</g>';
  });
  return '<svg class="rsGraph" viewBox="0 0 712 248" role="img" aria-label="'+esc(entries.map(([k,n])=>k+' '+n).join(', '))+'">'+body+'</svg>';
 }
 function deliveryUpdate(f,data){
  const items=data.records.filter(r=>r.source==='OpenProject');
  const stories=items.filter(r=>/^(user story|story)$/i.test(r.record_type));
  const open=stories.filter(r=>!r.closed),done=stories.length-open.length,total=stories.length;
  const count=pattern=>open.filter(r=>pattern.test(r.state)).length;
  const groomed=count(/^groomed$/i),coding=count(/^in development$|^coding$/i);
  const qa=count(/^(in qa|ready for qa|qa failed|awaiting final approval)$/i);
  const alerts=data.records.filter(r=>r.source==='Execution'&&r.record_type==='Action'&&r.label==='blocker'&&r.state==='open');
  const labelFor=f.projectName?f.projectName+' · '+f.name:f.name;
  const stamp=data.refreshedAt?new Date(data.refreshedAt).toLocaleString(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}):'No snapshot';
  const heading=`<div class="rsUpdateTop"><span data-copy-line>${esc(labelFor)} · ${esc(stamp)}</span><button data-copy-update>Copy update</button></div>`;
  const warning=data.tracker==='Stale'?'<p class="rsStale" data-copy-line>Last sync failed. This update reflects the previous snapshot.</p>':'';
  const notices=alerts.length?'<div class="rsNotice" data-copy-line><b>Operational follow-up</b> '+alerts.map(r=>esc(r.alert==='Work-item history needs recovery'?'Recover the work-item history and verify it against OpenProject.':r.alert||'Review the open blocker in Live Execution')).join(' · ')+'</div>':'';
  if(!total)return `<div class="rsUpdate">${heading}${warning}<h3 data-copy-line>Story progress unavailable</h3><p data-copy-line>${data.tracker==='Not linked'?'Link OpenProject to this feature to report on delivery.':data.tracker==='Not synced'?'Sync the feature in Dashboards to load its work packages.':'No user stories were found in this snapshot.'}</p>${notices}</div>`;
  const byId=new Map(open.map(r=>[r.reference,r]));
  const blocked=new Set(open.flatMap(r=>r.blocks||[]).filter(id=>byId.has(id)));
  const leads=open.filter(r=>!blocked.has(r.reference)&&(r.blocks||[]).some(id=>byId.has(id)))
   .sort((a,b)=>b.blocks.length-a.blocks.length||Number(a.reference)-Number(b.reference));
  const priority=leads.length?leads:open.filter(r=>!blocked.has(r.reference));
  const focused=priority.slice(0,3);
  const reach=new Set(focused.flatMap(r=>r.blocks||[]).filter(id=>byId.has(id)));
  const common=focused.length&&focused.every(r=>r.epic===focused[0].epic)?focused[0].epic:null;
  const headline=groomed===total?(total===1?'One story is':'All '+total+' stories are')+' groomed. None has moved into development.':
   done===total?'All '+total+' stories are closed.':done+' of '+total+' stories closed. '+coding+' in development and '+qa+' in QA or final review.';
  const noDate=open.filter(r=>!r.due).length;
  const dependency=reach.size?reach.size+' '+(reach.size===1?'open story depends':'open stories depend')+' on '+(focused.length===1?'one':focused.length)+(common?' '+common:'')+' '+(focused.length===1?'story':'stories')+'.':'';
  const schedule=!noDate?'':noDate===open.length?'No open story has a due date. A release date cannot yet be forecast from the plan.':noDate+' open stories have no target date.';
  const needsOwner=focused.some(r=>!r.assignee),needsDate=focused.some(r=>!r.due);
  const request=!open.length?'Confirm acceptance and release readiness.':!focused.length?'Review the dependency chain and agree which work can start.':
   (needsOwner&&needsDate?'Assign owners and agree target dates':needsOwner?'Assign owners':needsDate?'Agree target dates':'Confirm the next handoff')+' for '+(common?common+' work':'the priority stories')+'.';
  // Only surface successors whose outstanding story dependencies are covered
  // by this decision. An unassigned story is not automatically ready to start.
  const next= open.filter(r=>reach.has(r.reference)&&open.every(parent=>
   !(parent.blocks||[]).includes(r.reference)||focused.includes(parent)));
  const handoff=next.length?'After these dependencies clear, review '+next.slice(0,2).map(r=>r.label).join(' and ')+' for development.':'';
  const stages=[['Groomed',groomed],['Coding',coding],['QA & review',qa],['Closed',done]];
  const other=total-groomed-coding-qa-done;
  if(other)stages.push(['Other stages',other]);
  const epics=groups(stories,'epic');
  const details=epics.map(([epic,n])=>{
   const children=stories.filter(r=>label(r.epic)===epic);
   const statuses=groups(children,'state').map(([name,value])=>value+' '+name.toLowerCase()).join(' · ');
   const waiting=children.filter(r=>blocked.has(r.reference)).length;
   return `<details><summary><b>${esc(epic)}</b><span>${esc(statuses)}</span><span>${waiting?waiting+' waiting on dependencies':children.every(r=>r.closed)?'Closed':'No open story dependency'}</span></summary>
    ${children.map(r=>'<p>#'+esc(r.reference)+' · '+esc(r.label)+' — '+esc(r.state)+' · '+esc(r.assignee||'Unassigned')+' · '+esc(r.due||'No due date')+'</p>').join('')}</details>`;
  }).join('');
  return `<div class="rsUpdate">${heading}${warning}
   <h3 data-copy-line>${esc(headline)}</h3>
   <p class="rsLead" data-copy-line>${esc([dependency,schedule].filter(Boolean).join(' '))}</p>
   <div class="rsStage"><div><strong>${done} / ${total}</strong><span>Stories closed · ${Math.round(100*done/total)}%</span></div>
    ${stages.filter(([key])=>key!=='Closed').map(([key,n])=>'<div><strong>'+n+'</strong><span>'+key+'</span></div>').join('')}</div>
   <div class="rsDecision"><h4 data-copy-line>Next decision</h4><p data-copy-line>${esc(request)}</p>
    ${focused.map(r=>`<div data-copy-line><b>#${esc(r.reference)} · ${esc(r.label)}</b><span>${esc(r.assignee||'Unassigned')} · ${esc(r.due||'No due date')}</span></div>`).join('')}</div>
   ${handoff?'<p class="rsNext" data-copy-line>'+esc(handoff)+'</p>':''}
   <h4>Delivery by epic</h4><div class="rsEpics">${details}</div>
   ${notices}<small>OpenProject story status at the last sync. Completion measures closed stories, not estimated effort. Operational follow-up comes from Auto-PM.</small>
  </div>`;
 }
 function storyGraph(data){
  if(!data)throw Error('Story dependencies could not be loaded.');
  const stories=data.records.filter(r=>r.source==='OpenProject'&&/^(user story|story)$/i.test(r.record_type));
  if(!stories.length)return {stories:[],edges:[]};
  const nodes=new Map(stories.map(s=>[s.reference,{s,incoming:[],level:0}]));
  for(const {s} of nodes.values()){
   for(const id of s.blocks||[])nodes.get(id)?.incoming.push(s.reference);
  }
  const ready=[];
  for(const n of nodes.values()){
   n.remaining=n.incoming.length;
   if(!n.remaining)ready.push(n);
  }
  for(const n of ready){
   for(const id of n.s.blocks||[]){
    const next=nodes.get(id);
    if(!next)continue;
    next.level=Math.max(next.level,n.level+1);
    if(!--next.remaining)ready.push(next);
   }
  }
  const colors=s=>{
   if(/failed|blocked|cancelled|rejected/i.test(s.state))return 'red';
   if(s.closed||/^(done|completed|closed)$/i.test(s.state))return 'green';
   if(/^groomed$/i.test(s.state))return 'blue';
   if(/^(in dev(elopment)?|coding|in progress)$/i.test(s.state))return 'yellow';
   return /qa|review|approval/i.test(s.state)?'purple':'gray';
  };
  return {
   cycle:ready.length<nodes.size,
   stories:[...nodes.values()].map(({s,incoming,level})=>({
    id:s.reference,title:s.label,state:s.state||'Unknown',tone:colors(s),level,dependencies:incoming
   })),
   edges:[...nodes.values()].flatMap(({s,incoming})=>incoming.map(from=>({from,to:s.reference})))
  };
 }
 function showNetwork(pane,feature,api,initial){
  pane.classList.add('planningSupport');
  pane.innerHTML='<section class="supportNetwork"><header><div><h3>Dependency Network</h3><p>See what each story depends on and what it unlocks.</p></div><button type="button" data-network-refresh>Refresh network</button></header><div data-sync-note></div><div data-support-network role="status"></div><div data-network-detail></div></section>';
  let first=true;
  const load=async()=>{
   const snapshot=first?initial:await api('features/'+feature.id+'/reports/records');
   first=false;
   const graph=storyGraph(snapshot);
   pane.querySelector('[data-sync-note]').textContent=[
    snapshot.tracker==='Stale'?'Last sync failed. Showing the previous snapshot.':'',
    snapshot.refreshedAt?'OpenProject snapshot: '+new Date(snapshot.refreshedAt).toLocaleString():'',
    graph.cycle?'Dependency cycle detected. Select a story to check its prerequisites.':''
   ].filter(Boolean).join(' ');
   return graph;
  };
  void window.planningSupportUI.reference(feature,pane,{loadReport:load});
 }
 async function overview(host,api,arg,sub,selected){
  host.className='reportStudio';
  host.innerHTML='<p role="status">Loading report sources…</p>';
  try{
   const [projects,features,allowed]=await Promise.all([api('projects'),api('features'),api('features?reporting=1')]);
   const rights=new Set(allowed.map(f=>f.id));
   const active=features.filter(f=>rights.has(f.id)&&(!f.archived||f.id===arg));
   const projectMode=arg==='project';
   const feature=active.find(f=>projectMode?f.projectId===sub&&f.id===selected:f.id===arg);
   const pid=projectMode?sub:feature?.projectId,project=projects.find(p=>p.projectId===pid);
   if(projectMode?!project||(selected&&!feature):arg&&!feature)throw Error('This report requires active feature membership.');
   const scope=feature?[feature]:active.filter(f=>!pid||f.projectId===pid);
   const title=feature?.name||project?.name||'Workspace';
   const choices=projectMode?option('',project.name+' · All features')+active.filter(f=>f.projectId===pid).map(f=>option(f.id,f.name)).join(''):
    option('','All projects')+projects.map(p=>'<optgroup label="'+esc(p.name)+'">'+option('project/'+p.projectId,p.name+' · All features')+active.filter(f=>f.projectId===p.projectId).map(f=>option(f.id,f.name)).join('')+'</optgroup>').join('');
   host.innerHTML=`
    <div class="rsHead"><div><div class="rsCrumb">${esc(feature?feature.projectName:project?'Project':'All projects')}</div><h2>${esc(title)}</h2></div>
     ${feature&&!projectMode?'':'<select aria-label="Report scope" data-scope>'+choices+'</select>'}
     <button data-refresh title="Reload source records">${icon('M20 5v6h-6M4 19v-6h6M5 8a8 8 0 0 1 15 3M4 13a8 8 0 0 0 15 3')} Refresh</button>
     <button class="rsPrimary" data-build>＋ New dashboard</button>
    </div>
    <div class="rsTabs"><button data-tab="studio" aria-pressed="true">Dashboards</button><button data-tab="status" aria-pressed="false">Project update</button><button data-tab="explore" aria-pressed="false">Explore data</button><button data-tab="sources">Data sources</button></div>
    <div data-warning role="status"></div>
    <section data-pane="studio"><div class="rsRow rsDestination"><h3>Apache Superset</h3><label>Save dashboards in <select data-destination>${scope.map(f=>option(f.id,f.name)).join('')}</select></label></div><div data-native></div></section>
    <section data-pane="status" hidden aria-live="polite">Preparing project update…</section>
    <section data-pane="explore" hidden>
     <div class="rsGrid">
      <div class="rsCard rsChart">
       <div class="rsRow"><h3>Record count</h3><select data-dimension aria-label="Group by">${[['day','By day'],['source','By source'],['record_type','By type'],['state','By status'],['project','By project'],['feature','By feature']].map(([k,v])=>option(k,v)).join('')}</select>
       <select data-period aria-label="Time period">${option(7,'Last 7 days')+option(30,'Last 30 days')+option(0,'All dates')}</select></div>
       <div class="rsRow"><strong data-total>—</strong><span data-caption></span><div class="rsSwitch"><button data-mode="bars" aria-label="Bar chart" aria-pressed="true">${bars}</button><button data-mode="line" aria-label="Line chart" aria-pressed="false">${line}</button></div></div>
       <div data-plot role="status">Reading feature records…</div><div data-note></div>
      </div>
      <div class="rsCard"><div class="rsRow"><h3>Sources</h3><button data-reset>Show all</button></div><div data-filters></div></div>
     </div>
     <div class="rsCard rsRecords"><div class="rsRow"><h3>Records</h3><input data-search type="search" aria-label="Search records" placeholder="Search records"><button data-export disabled>${download} Export CSV</button></div>
      <div data-table></div><div class="rsRow rsPager"><span data-page></span><button data-prev>Previous</button><button data-next>Next</button></div>
     </div>
    </section>
    <section data-pane="sources" hidden><div class="rsCard"><h3>Data sources</h3><p>Auto-PM reads saved records directly. OpenProject uses the last successful tracker sync. Superset charts use the most recent dashboard sync for each feature.</p><div data-coverage-list></div></div></section>`;
   const root=host.firstElementChild;
   const q=s=>host.querySelector(s),all=s=>[...host.querySelectorAll(s)];
   if(feature){
    q('[data-destination]').parentElement.hidden=true;
    q('[data-tab=status]').insertAdjacentHTML('afterend','<button data-tab="dependencies">Story dependencies</button>');
    q('[data-pane=status]').insertAdjacentHTML('afterend','<section data-pane="dependencies" hidden>Loading story dependencies…</section>');
   }
   if(q('[data-scope]')){
    q('[data-scope]').value=selected||'';
    q('[data-scope]').onchange=e=>{
     if(projectMode)return overview(host,api,arg,sub,e.target.value);
     location.hash='#reports'+(e.target.value?'/'+e.target.value:'');
    };
   }
   q('[data-refresh]').onclick=()=>overview(host,api,arg,sub,selected);
   let nativeId,creating=false;
   function builder(create=false){
    const id=q('[data-destination]').value;
    if(!id){q('[data-native]').textContent='Select a project with an active feature membership to build a dashboard.';return;}
    if(nativeId===id&&!create&&!creating)return;
    creating=create;
    nativeId=id;
    const mount=document.createElement('div');q('[data-native]').replaceChildren(mount);
    render({host:mount,projectId:id,create,onCreated:()=>{creating=false;}});
   }
   function tab(name,create=false){
    for(const b of all('[data-tab]'))b.setAttribute('aria-pressed',String(b.dataset.tab===name));
    for(const p of all('[data-pane]'))p.hidden=p.dataset.pane!==name;
    if(name==='studio')builder(create);
   }
   all('[data-tab]').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
   q('[data-build]').onclick=()=>tab('studio',true);
   q('[data-destination]').onchange=()=>builder();
   tab('studio');
   const records=[],failed=[],coverage=[];
   let cursor=0;
   async function load(){
    while(cursor<scope.length){
     const f=scope[cursor++];
     try{
      const data=await api('features/'+f.id+'/reports/records');
      for(const row of data.records)records.push({...row,project:f.projectName,feature:f.name});
      coverage.push({f,data});
     }catch(e){failed.push(f.name+' · '+e.message);}
    }
   }
   await Promise.all(Array.from({length:Math.min(3,scope.length)},load));
   if(host.firstElementChild!==root)return;
   if(!scope.length)failed.push('No active feature memberships in this scope.');
   q('[data-warning]').textContent=failed.join(' · ');
   const statusPane=q('[data-pane="status"]');
   if(feature)showNetwork(q('[data-pane=dependencies]'),feature,api,coverage[0]?.data);
   statusPane.innerHTML=coverage.map(({f,data})=>deliveryUpdate(f,data)).join('');
   for(const button of all('[data-copy-update]'))button.onclick=async()=>{
    const article=button.closest('.rsUpdate');
    const text=[...article.querySelectorAll('[data-copy-line],.rsStage')].map(el=>
     el.matches('.rsStage')?[...el.children].map(c=>c.innerText.replace(/\s+/g,' ')).join(' · '):el.innerText.trim()).join('\n\n');
    try{await navigator.clipboard.writeText(text);button.textContent='Copied';}
    catch{button.textContent='Select the text to copy';}
   };
   const limits=new Map(projects.map(p=>[p.projectId,p.idleDays??14]));
   q('[data-coverage-list]').innerHTML=coverage.map(({f,data})=>`<article><div class="rsRow"><h4>${esc(f.name)}</h4><button data-open="${esc(f.id)}">Open builder</button></div>
    <p>${esc(f.projectName)} · ${Date.now()-Date.parse(f.updated_at)>=(limits.get(f.projectId)||14)*86400000?'Needs review':'Active'} · ${f.finalized?'Plan finalized':'Plan in progress'} · ${f.documentation?'Documented':'No documentation'}</p>
    <div class="rsChips">${groups(data.records,'source').map(([k,n])=>'<span>'+esc(k)+' <b>'+number(n)+'</b></span>').join('')}</div>
    <p>OpenProject · ${esc(data.tracker)} &nbsp; / &nbsp; Superset · ${data.refreshedAt?esc(new Date(data.refreshedAt).toLocaleString()):'Not synced'}</p>
    <p>${esc((data.warnings||[]).join(' · '))}</p></article>`).join('');
   all('[data-open]').forEach(b=>b.onclick=()=>{q('[data-destination]').value=b.dataset.open;tab('studio');});
   records.sort((a,b)=>(Date.parse(b.recorded_at)||0)-(Date.parse(a.recorded_at)||0));
   let page=0,filtered=[],source='',mode='bars';
   const breakdown=groups(records,'source');
   const period=q('[data-period]'),dimension=q('[data-dimension]'),search=q('[data-search]');
   if(!records.some(r=>Date.parse(r.recorded_at)>Date.now()-6*86400000)){period.value='0';dimension.value='record_type';}
   function table(){
    const visible=filtered.slice(page*12,page*12+12);
    q('[data-table]').innerHTML=visible.length?'<table><thead><tr><th>Record</th><th>Source</th><th>Feature</th><th>Status</th><th>Updated</th></tr></thead><tbody>'+visible.map(r=>'<tr><td><b>'+esc(r.label||r.record_type)+'</b><small>'+esc(r.record_type)+'</small></td><td>'+esc(r.source)+'</td><td>'+esc(r.feature)+'</td><td>'+esc(r.state||'—')+'</td><td>'+esc(r.recorded_at?new Date(r.recorded_at).toLocaleString():'—')+'</td></tr>').join('')+'</tbody></table>':'<p>No records match these filters.</p>';
    q('[data-page]').textContent=visible.length?(page*12+1)+'–'+(page*12+visible.length)+' of '+number(filtered.length):'0 records';
    q('[data-prev]').disabled=!page;q('[data-next]').disabled=(page+1)*12>=filtered.length;
   }
   function update(){
    page=0;
    const days=Number(period.value),start=new Date(),term=search.value.toLowerCase().trim();
    start.setHours(0,0,0,0);start.setDate(start.getDate()-days+1);
    const matches=records.filter(r=>(!source||r.source===source)&&(!term||[r.label,r.record_type,r.state,r.source,r.project,r.feature].join(' ').toLowerCase().includes(term)));
    filtered=days?matches.filter(r=>Date.parse(r.recorded_at)>=+start):matches;
    const dated=dimension.value==='day';
    q('.rsSwitch').hidden=!dated;
    q('[data-total]').textContent=number(filtered.length);
    q('[data-caption]').textContent=source||'All sources';
    q('[data-note]').textContent=days?number(matches.length-filtered.length)+' outside this period or undated':'Includes records without dates';
    q('[data-plot]').innerHTML=filtered.length?(dated?plot(trend(filtered,days),mode):plot(groups(filtered,dimension.value),'rank')):'<p>No matching activity. Try all dates or clear your filters.</p>';
    q('[data-export]').disabled=!filtered.length;table();
    all('[data-source]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.source===source)));
   }
   q('[data-filters]').innerHTML=breakdown.map(([name,total],i)=>'<button data-source="'+esc(name)+'"><span><i style="background:'+colors[i%colors.length]+'"></i>'+esc(name)+'</span><b>'+number(total)+'</b></button>').join('')+'<small>Source totals include all dates.</small>';
   all('[data-source]').forEach(b=>b.onclick=()=>{source=source===b.dataset.source?'':b.dataset.source;period.value='0';dimension.value='record_type';update();});
   q('[data-reset]').onclick=()=>{source='';period.value='0';dimension.value='source';search.value='';update();};
   period.onchange=()=>{if(period.value==='0'&&dimension.value==='day')dimension.value='source';update();};
   dimension.onchange=()=>{if(dimension.value==='day'&&period.value==='0')period.value='30';update();};
   search.oninput=update;
   all('[data-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.mode;all('[data-mode]').forEach(t=>t.setAttribute('aria-pressed',String(t===b)));update();});
   q('[data-next]').onclick=()=>{page++;table();};q('[data-prev]').onclick=()=>{page--;table();};
   q('[data-export]').onclick=()=>csv(filtered);
   update();
  }catch(error){
   host.textContent=error.message+' ';
   const retry=document.createElement('button');retry.textContent='Retry';
   retry.onclick=()=>overview(host,api,arg,sub,selected);host.append(retry);
  }
 }
 window.AutoPMReports={render,overview,settings};
})();

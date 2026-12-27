'use strict';
// Both the workspace dialog and the personal Runner use this editor.
function retryJsonEditor(input,original,{fixedItems=false,estimate,model,runnerBudget,summary,models}={}){
 input.value=original;
 const parse=text=>JSON.parse(text,typeof JSON.rawJSON==='function'?
  (_,value,context)=>typeof value==='number'?JSON.rawJSON(context.source):value:undefined);
 const container=v=>v!==null&&typeof v==='object'&&!JSON.isRawJSON?.(v);
 let root,prefix='';
 try{root=parse(original);}
 catch{
  // Some generation calls prepend instructions to a JSON payload.
  const start=original.search(/^[ \t]*[\[{]/m);
  if(start<=0)return ()=>input.value;
  prefix=original.slice(0,start);
  try{root=parse(original.slice(start));}catch{return ()=>input.value;}
 }
 if(!container(root))return ()=>input.value;
 const array=Array.isArray(root),count=root.length;
 const add=(parent,tag,text)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  parent.append(node);
  return node;
 };
 const panel=document.createElement('div');
 (input.closest('label')||input).before(panel);
 panel.className='retrySections';
 const button=(parent,text,action)=>{
  const node=add(parent,'button',text);
  node.type='button';node.onclick=action;
  return node;
 };
 const budget=add(panel,'div');budget.className='retryBudget';
 const budgetRow=add(budget,'div');
 budgetRow.style.cssText='display:flex;align-items:center;gap:6px 16px;flex-wrap:wrap';
 const status=add(budgetRow,'p');
 status.style.cssText='flex:1 1 auto;min-width:0';
 status.setAttribute('role','status');
 const meter=add(budget,'progress');
 meter.hidden=true;meter.style.width='100%';
 meter.setAttribute('aria-label','Total context used');
 const tabs=add(panel,'div');tabs.className='retryTabs';
 const sectionsTab=button(tabs,'Sections',()=>changePane(false));
 const previewTab=button(tabs,'Preview',()=>changePane(true));
 function changePane(read){
  panel.dataset.reading=String(read);
  sectionsTab.setAttribute('aria-pressed',String(!read));
  previewTab.setAttribute('aria-pressed',String(read));
 }
 changePane(false);
 const panes=add(panel,'div');panes.className='retryPanes';
 const left=add(panes,'div'),right=add(panes,'div');
 const controls=add(left,'div');controls.className='retryBar';
 add(controls,'strong',fixedItems?'Text items':'Include in request');
 const reset=button(controls,'Restore original input');
 const mobileReset=button(tabs,'Restore original input',()=>reset.click());
 mobileReset.className='mobileReset';
 const search=add(left,'input');
 search.type='search';search.placeholder='Find a field or value';
 search.setAttribute('aria-label',search.placeholder);
 search.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
 const crumbs=add(left,'nav');crumbs.className='sectionPath';
 const tree=add(left,'div');tree.className='retryTree';
 const pager=add(left,'nav');pager.className='sectionPager';
 let folder=[],focus=[],pageIndex=0,detailPage=0;
 const bar=add(right,'div');bar.className='retryBar';
 const heading=add(bar,'strong','Request preview');
 heading.style.marginInlineEnd='auto';
 const toggle=button(bar,'Edit JSON',()=>setRaw(input.hidden));
 const toolbar=add(right,'nav');toolbar.className='sectionActions';
 const reader=add(right,'div');reader.className='retryReader';reader.tabIndex=0;
 input.setAttribute('aria-label','Edit JSON input');
 const oldLabel=input.closest('label');
 right.append(input);
 if(oldLabel)oldLabel.remove();
 function setRaw(raw){
  if(raw)changePane(true);
  reader.hidden=raw;input.hidden=!raw;
  toggle.textContent=raw?'Read preview':'Edit JSON';
  heading.textContent=raw?'Full request JSON':'Request preview';
  toolbar.hidden=raw;if(raw)input.focus();else if(focus.length)heading.textContent=labelFor(focus);
 }
 input.hidden=true;
 input.addEventListener('invalid',()=>setRaw(true));
 const help=add(panel,'small',fixedItems?'Keep one text per original item in the same order.':'Uncheck to omit a section. Select its name to read it. Changes apply to this retry only.');
 help.className='retryHint';
 const error=add(panel,'p');
 error.setAttribute('role','alert');
 input.removeAttribute('maxlength');
 let compact,base,removed=new Set();
 const labels=new Map(),fmt=n=>n.toLocaleString();
 let timer,version=0,filtered,initialPreview=true;
 function stop(){
  clearTimeout(timer);version++;
  meter.hidden=true;
  delete status.dataset.over;
 }
 function refresh(){
  stop();deficit=null;
  if(!filtered||!compact||compact.length>1000000){status.textContent='';return;}
  const current=version;
  status.textContent='Counting tokens...';
  timer=setTimeout(async()=>{
   if(!panel.isConnected)return;
   const targets=[],paths=[],parts=[];
   function visit(value,originalValue,path,indexes){
    if(!container(value))return;
    let index=0;
    for(const key of Object.keys(originalValue)){
     const next=[...path,key],id=JSON.stringify(next);
     if(removed.has(id)){const label=labels.get(id);if(label)label.textContent='0 tokens';continue;}
     const label=labels.get(id),position=[...indexes,index++];
     if(!label){
      if(!search.value.trim()&&!folder.length&&!pageIndex)break;
      visit(value[Array.isArray(value)?position.at(-1):key],originalValue[key],next,position);
      continue;
     }
     targets.push(label);paths.push(position);
     const child=value[Array.isArray(value)?position.at(-1):key];
     if(runnerBudget)parts.push((Array.isArray(value)?'':JSON.stringify(key)+':')+JSON.stringify(child));
     visit(child,originalValue[key],next,position);
    }
   }
   function show(result){
    if(current!==version||!panel.isConnected)return;
    const {inputTokens,outputTokens,marginTokens,contextTokens,sections}=result;
    if(!Number.isFinite(inputTokens))throw Error();
    targets.forEach((label,i)=>label.textContent=Number.isFinite(sections[i])?fmt(sections[i])+' tokens':'Unavailable');
    const name=(result.model||model||'Model')+(runnerBudget?' - conservative Runner token estimate':' - estimated tokens');
    if(![contextTokens,outputTokens,marginTokens].every(Number.isFinite)||contextTokens<1){
     status.textContent=name+' - '+fmt(inputTokens)+' input. Full context budget unavailable.';
     return;
    }
    const split=result.split;
    const total=split?.peak??(inputTokens+outputTokens+marginTokens),left=contextTokens-total;
    deficit=-left;status.replaceChildren();
    const fitAction=budget.querySelector('.compressionTools>button:last-child');if(fitAction)fitAction.hidden=left>=0;
    add(status,'strong',split?(result.model||model)+' · Automatic review in ~'+split.requests+' requests':name);
    add(status,'strong',(split?'Estimated peak ':'')+fmt(total)+' / '+fmt(contextTokens)+' tokens - '+fmt(Math.abs(left))+(left<0?' over limit':' remaining'));
    status.dataset.over=String(left<0);
    meter.hidden=false;meter.max=contextTokens;meter.value=Math.min(total,contextTokens);
    meter.style.accentColor=left<0?'#b52823':'#13765c';
    meter.title=result.estimation||'Runner admission estimate';
   }
   try{
    visit(filtered,base,[],[]);
    if(runnerBudget){
     // Match the direct Runner's conservative serialized-request admission rule.
     const count=text=>new TextEncoder().encode(JSON.stringify(text)).length-2;
     show({...runnerBudget,inputTokens:runnerBudget.fixedTokens+count(compact),sections:parts.map(count)});
    }else if(estimate){
     const data={input:compact,prefixLength:prefix.length};
     const result=await estimate({...data,initialPreview,paths:paths.slice(0,1000)});
     if(current!==version||!panel.isConnected)return;
     if(initialPreview&&result.preparedInput&&input.hidden&&compact===original){
      initialPreview=false;
      root=parse(result.preparedInput.slice(prefix.length));
      reset.onclick();
      return;
     }
     initialPreview=false;
     for(let i=1000;i<paths.length;i+=1000){
      if(current!==version||!panel.isConnected)return;
      const next=await estimate({...data,paths:paths.slice(i,i+1000)});
      result.sections.push(...next.sections);
     }
     show(result);
    }else throw Error();
   }catch{
    if(current!==version)return;
    status.textContent='Token estimate unavailable. The model will check the request when you retry.';
    for(const label of targets)label.textContent='Unavailable';
   }
  },120);
 }
 function validate(value){
  const json=JSON.stringify(value);
  compact=prefix+json;
  const message=!container(value)||Array.isArray(value)!==array?'Keep the original JSON structure at the top level.':
   fixedItems&&(value.length!==count||value.some(item=>typeof item!=='string'))?'Keep one string per original item.':
   !Object.keys(value).length?'Include at least one section.':
   compact.length>1000000?'Reduce the input to 1,000,000 characters or fewer.':'';
  input.setCustomValidity(message);
  error.textContent=message;
  filtered=value;
  renderReader();
  refresh();
 }
 function preview(){
  // Paths refer to the original array indexes even after earlier items are omitted.
  function select(value,path){
   if(!container(value))return value;
   const entries=[];
   for(const [key,child] of Object.entries(value)){
    const next=[...path,key];
    if(!removed.has(JSON.stringify(next)))entries.push([key,select(child,next)]);
   }
   return Array.isArray(value)?entries.map(entry=>entry[1]):Object.fromEntries(entries);
  }
  const filtered=select(base,[]);
  input.value=prefix+JSON.stringify(filtered,null,2);
  validate(filtered);
 }
 const display=(value,key)=>Array.isArray(value)?'Item '+(Number(key)+1):key;
 const friendly=k=>String(k).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]+/g,' ').replace(/^./,s=>s.toUpperCase());
 function labelFor(path){
  const k=path.at(-1),parent=at(base,path.slice(0,-1)),value=parent?.[k];
  if(!Array.isArray(parent))return friendly(k);
  const title=value?.title||value?.name||value?.key||value?.id;
  return title&&typeof title==='string'?title:display(parent,k);
 }
 function move(path,read=true){
  const previous=folder;
  focus=path;folder=container(at(base,path))?path:path.slice(0,-1);
  if(!search.value&&keyOf(folder)!==keyOf(previous))pageIndex=0;
  detailPage=0;
  if(!read){search.value='';pageIndex=0;}
  setRaw(false);filterTree();renderReader();
  if(!read||!path.length)changePane(false);
  else changePane(true);
 }
 function text(value){return typeof value==='string'?value:JSON.stringify(value);}
 function renderReader(){
  reader.replaceChildren();toolbar.replaceChildren();reader.scrollTop=0;
  if(!filtered)return;
  if(!focus.length||at(base,focus)===undefined||removed.has(keyOf(focus))){
   const included=Object.keys(base).filter(k=>!removed.has(keyOf([k])));
   const first=included.find(k=>container(base[k]))??included[0];
   focus=first===undefined?[]:[first];detailPage=0;
  }
  heading.textContent=focus.length?labelFor(focus):'Request preview';
  heading.title=focus.join(' / ');
  for(const jump of tree.querySelectorAll('.retryJump'))jump.setAttribute('aria-current',String(jump.dataset.path===keyOf(focus)));
  if(!focus.length){add(reader,'p','No sections selected.');return;}
  const value=at(base,focus);
  if(focus.length>1)button(toolbar,'← Back',()=>move(focus.slice(0,-1)));
  if(summary)sectionTools(toolbar,focus,value);
  if(prefix&&focus.length===1){const d=add(reader,'details');add(d,'summary','Prompt instructions');add(d,'p',prefix);}
  const detail=add(reader,'article');detail.className='reading';
  if(!container(value)){
   const content=text(value)||'(empty)';
   const chunks=content.match(/[\s\S]{1,1600}(?:\s|$)|[\s\S]{1,1600}/gu)||[content];
   detailPage=Math.min(detailPage,chunks.length-1);
   add(detail,'p',chunks[detailPage]);
   const nav=add(reader,'nav');nav.className='sectionPager';
   pages(nav,detailPage,chunks.length,1,n=>{detailPage=n;renderReader();});
   return;
  }
  const keys=Object.keys(value).filter(k=>!removed.has(keyOf([...focus,k])));
  if(!keys.length)add(detail,'p','No included fields.');
  detailPage=Math.min(detailPage,Math.max(0,Math.ceil(keys.length/6)-1));
  for(const key of keys.slice(detailPage*6,detailPage*6+6)){
   const path=[...focus,key],v=value[key],section=add(detail,'section');
   const go=button(section,labelFor(path),()=>move(path));go.className='openField';
   if(container(v))add(section,'small',Object.keys(v).length+(Array.isArray(v)?' items':' fields')+'  ›');
   else{
    const t=text(v)||'(empty)';
    add(section,'p',t.length>260?t.slice(0,260)+'…':t);
    if(t.length>260)button(section,'Read full text',()=>move(path));
   }
  }
  const nav=add(reader,'nav');nav.className='sectionPager';
  pages(nav,detailPage,keys.length,6,n=>{detailPage=n;renderReader();});
 }
 function pages(nav,current,count,size,go){
  nav.replaceChildren();nav.hidden=count<=size;
  if(nav.hidden)return;
  button(nav,'Previous',()=>go(current-1)).disabled=!current;
  add(nav,'small',(current*size+1)+'–'+Math.min(count,(current+1)*size)+' of '+count);
  button(nav,'Next',()=>go(current+1)).disabled=(current+1)*size>=count;
 }
 // Proposals are scoped to this dialog and never mutate the parsed original.
 const picks=new Set(),locks=new Map(),changes=new Map();
 const keyOf=path=>JSON.stringify(path);
 const at=(data,path)=>path.reduce((v,k)=>v?.[k],data);
 const protectedPath=path=>path.some((key,i)=>locks.get(keyOf(path.slice(0,i+1)))??(key!=='authorized_context'&&/require|constraint|acceptance|mandatory|decision|permission|contract|schema|validation|^id$|^key$|^type$|^role$|^model$|^url$|^path$|^version$|rule|auth|criteria|assumption/i.test(key)));
 let deficit=null,session=0,cancel;
 function replace(path,value,label){
  const id=keyOf(path);
  at(base,path.slice(0,-1))[path.at(-1)]=value;
  changes.set(id,label);
  filterTree();preview();
 }
 function sectionTools(wrap,path,child){
  const id=keyOf(path),tools=add(wrap,'span');
  tools.className='compressionTools';
  const pick=button(tools,picks.has(id)?'Remove from AI summary':'Add to AI summary',()=>{
   if(picks.has(id))picks.delete(id);else picks.add(id);
   pick.textContent=picks.has(id)?'Remove from AI summary':'Add to AI summary';updatePicks();
  });
  pick.hidden=protectedPath(path)&&!picks.has(id);
  const icons=add(wrap,'span');
  icons.style.cssText='display:flex;gap:4px;margin-inline-start:auto';
  function icon(label,d,action){
   const control=button(icons,'',action);
   control.title=label;
   control.setAttribute('aria-label',label);
   control.style.cssText='display:grid;place-items:center;width:36px;height:36px;padding:0';
   const ns='http://www.w3.org/2000/svg';
   const svg=document.createElementNS(ns,'svg'),shape=document.createElementNS(ns,'path');
   for(const [key,value] of Object.entries({viewBox:'0 0 24 24',width:18,height:18,fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true}))svg.setAttribute(key,value);
   shape.setAttribute('d',d);svg.append(shape);control.append(svg);
   return control;
  }
  const locked=protectedPath(path);
  const lock=icon(locked?'Unlock section':'Lock section',
   'M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2ZM12 14v3M7 10V7a5 5 0 0 1 10 0'+(locked?'v3':''),
   ()=>{locks.set(id,!locked);renderReader();toolbar.querySelector('button[aria-label]')?.focus();});
  if(locked)lock.style.background='var(--pale)';
  icon('Edit section','M15 5l4 4M4 16 17 3a2.83 2.83 0 0 1 4 4L8 20l-5 1Z',()=>{
   changePane(true);setRaw(false);reader.replaceChildren();
   toolbar.replaceChildren();button(toolbar,'Cancel edit',renderReader);add(reader,'strong',path.join(' / '));
   const area=add(reader,'textarea');area.rows=9;area.value=JSON.stringify(child,null,2);
   button(reader,'Save edit',()=>{
    try{
     const value=parse(area.value);
     if(typeof value!==typeof child||Array.isArray(value)!==Array.isArray(child)||(child===null)!==(value===null))throw Error();
     replace(path,value,'Edited');
    }catch{error.textContent='Enter JSON of the same type.';}
   });
  });
  if(changes.has(id)||removed.has(id)||JSON.stringify(child)!==JSON.stringify(at(root,path))){
   add(tools,'small',removed.has(id)?'Excluded':changes.get(id)||'Edited');
   if(at(root,path)!==undefined)button(tools,'Restore',()=>{
    removed.delete(id);changes.delete(id);replace(path,parse(JSON.stringify(at(root,path))),'Original');
   });
  }
 }
 let selectedButton,actions;
 function updatePicks(){
  if(!selectedButton)return;
  if(picks.size)toggle.after(selectedButton);
  else actions.prepend(selectedButton);
  selectedButton.textContent=picks.size?'Summarize selected ('+picks.size+')':'Summarize with AI';
  selectedButton.title=picks.size?'Review AI summaries of the selected fields before applying them.':'Choose a model to summarize eligible fields and review its suggestions.';
 }
 if(summary){
  actions=add(budgetRow,'div');actions.className='compressionTools';
  actions.style.cssText='padding:0;margin-inline-start:auto';
  const notice=add(budget,'span');notice.setAttribute('aria-live','polite');
  selectedButton=button(actions,'Summarize with AI',()=>configure(!picks.size));updatePicks();
  const fit=button(actions,'Apply auto-fix',async()=>{
   if(!estimate||!compact)return;
   if(locks.size){notice.textContent='Restore the original or use AI to respect custom locks.';return;}
   const prior=compact,stamp=version;
   fit.disabled=true;notice.textContent='Checking fit…';
   try{
    const result=await estimate({input:prior,autoPreview:true,paths:[]});
    if(stamp!==version||compact!==prior||reader.querySelector('.compressionForm')){notice.textContent='Input changed. Try again.';return;}
    if(result.split){notice.textContent='Review will split automatically. No manual summary needed.';refresh();return;}
    if(!result.fittedInput){
     notice.textContent=result.remaining?'Required content still exceeds the budget by '+fmt(result.remaining)+' tokens. Review summary options below.':'Automatic shortening is unavailable for this input.';
     if(result.remaining)configure(true);
     return;
    }
    load(parse(result.fittedInput.slice(prefix.length)));preview();changePane(false);
    notice.textContent='Shortened locally for this retry.';
    button(notice,'Undo',()=>{load(parse(prior.slice(prefix.length)));preview();notice.replaceChildren();});
   }catch{notice.textContent='Fit unavailable. Try AI or a larger model.';}
   finally{fit.disabled=false;}
  });
  fit.title='Shorten the prompt locally to fit the model. Review or undo before retrying.';
 }
 function configure(fit){
  cancel?.();
  session++;
  changePane(true);setRaw(false);reader.replaceChildren();reader.scrollTop=0;
  const pane=add(reader,'div');pane.className='compressionForm';
  const list=[],seen=new Set();
  function collect(value,path,selected){
   const id=keyOf(path);
   if(removed.has(id)||protectedPath(path))return;
   selected=selected||picks.has(id);
   if(container(value)){
    for(const key of Object.keys(value))collect(value[key],[...path,key],selected);
   }else if(typeof value==='string'&&value.trim()&&(fit||selected)){
    const priority=seen.has(value)?0:['visual|design|style|wireframe','research|analysis|evidence','background|project','histor|previous'].findIndex(re=>new RegExp(re,'i').test(id))+1||5;
    seen.add(value);
    if(selected||value.length>=120)list.push({path,value,priority,size:Math.ceil(value.length/4)});
   }
  }
  collect(base,[],false);
  const title=add(pane,'h3',fit?'Summarize with AI':'Summarize selected fields with AI');
  const note=add(pane,'p');
  const back=button(pane,'Back to preview',()=>{cancel?.();renderReader();});
  if(fit&&!(deficit>0)){note.textContent=deficit===null?'Wait for a complete budget estimate.':'The input already fits.';return;}
  if(!list.length){note.textContent=fit?'Remove '+fmt(deficit)+' tokens. No eligible long text was found. Select a shorter field manually or exclude an optional section.':'Select unlocked text or its parent section first.';return;}
  list.sort((a,b)=>a.priority-b.priority||b.size-a.size);
  back.hidden=true;
  const settings=add(pane,'section');settings.className='summarySettings';
  const select=(label,items)=>{
   const el=add(add(settings,'label',label),'select');
   items.forEach(item=>el.add(new Option(item,item)));return el;
  };
  const level=select('Compression',['Balanced · 50%','Light · 75%','Aggressive · 25%','Custom','Automatically fit']);
  if(fit)level.selectedIndex=4;
  const target=add(settings,'input');target.type='number';target.value='500';target.min='1';target.hidden=true;
  const purpose=select('Purpose',['General summary','Architecture','Functional requirements','Technical implementation','Business rules and constraints','API and data requirements','Custom']);
  const together=select('Multiple fields',['Independent summaries','Summarize together']);
  const instructions=add(add(settings,'label','Instructions (optional)'),'textarea');instructions.rows=2;instructions.placeholder='What should the summary preserve?';
  const modelChoice=select('Summary model',[]);
  for(const option of models.options)if(option.value)modelChoice.add(option.cloneNode(true));
  const advanced=add(settings,'details');add(advanced,'summary','More options');
  advanced.append(purpose.parentNode,together.parentNode);
  settings.prepend(modelChoice.parentNode);
  const capacity=add(modelChoice.parentNode,'small');
  const consent=add(pane,'label','Send to external provider and allow charges ');
  const confirmed=add(consent,'input');confirmed.type='checkbox';
  const plan=add(pane,'details');const totals=add(plan,'summary');
  const rows=add(plan,'div');
  let work=[],measured=false;
  function propose(){
   target.hidden=level.selectedIndex!==3;
   rows.replaceChildren();work=[];
   let need=deficit,savings=0;
   for(const item of list){
    const size=item.size;
    const goal=Math.max(1,Math.round([size*.5,size*.75,size*.25,+target.value,Math.max(size*.15,size-need)][level.selectedIndex]));
    if(level.selectedIndex===4&&(need<=0||goal>=size))continue;
    need-=size-goal;savings+=size-goal;
    work.push({...item,goal});
   }
   // For a tight fit, share the remaining deficit across eligible long fields.
   // Keep at least 10% or 32 tokens without increasing already smaller goals.
   if(level.selectedIndex===4&&need>0){
    const spare=work.map(({goal,size})=>Math.max(0,goal-Math.max(32,Math.ceil(size*.1))));
    let available=spare.reduce((a,b)=>a+b,0);
    for(let i=0;i<work.length&&available&&need>0;i++){
     const cut=Math.min(spare[i],Math.ceil(need*spare[i]/available));
     work[i].goal-=cut;
     savings+=cut;need-=cut;available-=spare[i];
    }
   }
   for(const {path,size,goal} of work)add(rows,'div',path.join(' / ')+' · '+size+' → '+goal);
   totals.textContent=work.length+' text field(s) · about '+fmt(savings)+' tokens saved';
   note.textContent=level.selectedIndex===4
    ?!measured?'Checking how much text can be shortened...'
     :need>0?'Need to remove '+fmt(deficit)+' tokens. The plan saves about '+fmt(savings)+', leaving '+fmt(need)+' over the limit. Exclude an optional section or use a larger context.'
     :'Estimated savings cover the '+fmt(deficit)+' tokens needed. Check the total after accepting.'
    :'Structured fields stay in place. Review each proposed text change.';
  }
  level.onchange=target.oninput=propose;propose();
  const progress=add(pane,'p');
  const results=add(pane,'div');results.className='summaryResults';
  const footer=add(pane,'nav');footer.className='summaryFooter';
  let external=false,ready=false;
  const generate=button(footer,'Generate summaries',async()=>{
   if(!ready||external&&!confirmed.checked){progress.textContent='Verify model capacity and confirm any external charges.';return;}
   const snapshot=compact,proposals=[];
   const choice=JSON.parse(modelChoice.value),confirmedExternal=confirmed.checked;
   const task=purpose.value+'\n'+instructions.value;
   const batch=work.slice();
   const grouped=together.selectedIndex===1&&batch.length>1;
   const jobs=grouped?[{path:['group'],goal:batch.reduce((n,item)=>n+item.goal,0),value:JSON.stringify(batch.map(({path,value})=>({path,value})))}]:batch;
   const current=++session;
   generate.disabled=true;results.replaceChildren();
   let request;
   cancel=()=>{session++;if(request)summary({...request,action:'cancel'}).catch(()=>{});progress.textContent='Cancelled';generate.disabled=false;cancel=null;};
   try{
    if(!jobs.length)throw Error('No eligible fields.');
    if(jobs.length>16&&external&&!confirm('This plan uses '+jobs.length+' separate summaries and may incur additional charges. Continue?'))return;
    for(const item of jobs){
     if(current!==session||!pane.isConnected||snapshot!==compact)return;
     const {path,value,goal}=item;
     request={...choice,confirmExternal:confirmedExternal,text:value,path:keyOf(path),target:goal,instructions:task+(grouped?' Return summary as a JSON-encoded array of objects with identical path arrays in source order and compressed value strings.':''),
     regenerate:generate.textContent==='Regenerate'};
     const report=msg=>progress.textContent=(proposals.length+1)+' / '+work.length+' · '+path.join(' / ')+' '+msg;
     report('Preparing…');
     const timer=setInterval(async()=>{
      try{const state=await summary({...request,action:'status'});if(state.part&&current===session)report('Pass '+state.round+' · chunk '+state.part);}catch{}
     },3000);
     let answer;
     try{answer=await summary({...request,action:'generate'});}finally{clearInterval(timer);}
     if(current!==session||!pane.isConnected||snapshot!==compact)return;
     if(grouped){
      const values=JSON.parse(answer.summary);
      if(!Array.isArray(values)||values.length!==batch.length||values.some((entry,i)=>keyOf(entry.path)!==keyOf(batch[i].path)||typeof entry.value!=='string'||!entry.value.trim()))throw Error('Summary structure changed. Retry independently.');
      const {sizes}=await summary({...choice,action:'sizes',values:values.map(x=>x.value)});
      values.forEach(({path,value},i)=>review(path,batch[i].value,{...answer,originalTokens:batch[i].size,tokens:sizes[i],summary:value,audit:i?[]:answer.audit}));
     }else review(path,value,answer);
    }
    function review(path,value,answer){
     const {originalTokens:n,tokens:m}=answer;
     const card=add(results,'div');
     const check=add(add(card,'label',path.join(' / ')+' · '+n+' → '+m+' tokens ('+(100*(n-m)/n).toFixed(1)+'% saved)'),'input');
     check.type='checkbox';check.checked=m<n;
     const before=add(card,'details');add(before,'summary','Original');add(before,'pre',value);
     const edit=add(card,'textarea');edit.rows=5;edit.value=answer.summary;
     for(const audit of answer.audit)add(card,'p','Pass '+audit.round+' · '+audit.part+' · Retained '+audit.retained+' · Omitted '+audit.omitted+' · Risks '+audit.risks);
     proposals.push({check,edit,path,n,m});
    }
    progress.textContent='Review before accepting · '+proposals.reduce((s,x)=>s+x.n-x.m,0)+' tokens saved';
    generate.textContent='Regenerate';
    const accept=button(results,'Accept selected summaries',()=>{
     if(snapshot!==compact||current!==session)return;
     for(const {check,edit,path,n,m} of proposals)if(check.checked&&edit.value.trim()&&!protectedPath(path))replace(path,edit.value,'Summarized '+n+' → '+m);
    });
    results.prepend(accept);settings.hidden=plan.hidden=note.hidden=true;title.textContent='Review summaries';close.textContent='Reject';reader.scrollTop=0;
   }catch(e){progress.textContent=e.message;generate.textContent='Retry failed chunk';}
   finally{if(current===session){generate.disabled=false;cancel=null;}}
  });
  const close=button(footer,'Cancel',()=>{cancel?.();renderReader();});
  footer.prepend(close);
  modelChoice.onchange=async()=>{
   ready=false;confirmed.checked=false;consent.hidden=true;
   const value=modelChoice.value;
   capacity.textContent='Checking capacity…';
   try{
    const result=await summary({...JSON.parse(value),action:'capacity'});
    if(value!==modelChoice.value)return;
    external=result.external;consent.hidden=!external;
    capacity.textContent=fmt(result.contextTokens)+' verified context tokens';
    const values=list.map(x=>x.value);
    const preview=estimate?await estimate({input:'',paths:[],fitValues:values}):null;
    const sizes=preview?.fitSizes??(await summary({...JSON.parse(value),action:'sizes',values})).sizes;
    if(value!==modelChoice.value)return;
    list.forEach((item,i)=>item.size=sizes[i]);measured=true;propose();ready=true;
   }catch{capacity.textContent='Capacity unavailable. Select an installed or configured model.';}
  };
  modelChoice.onchange();
  panel.closest('dialog')?.addEventListener('close',()=>cancel?.(),{once:true});
 }
 function row(parent,value,key,path,match=false){
  const child=value[key],next=[...path,key],id=JSON.stringify(next);
  const wrap=add(parent,'div'),line=add(wrap,'div');line.className='retryLine';
  const name=display(value,key);
  const label=add(line,'label'),box=add(label,'input');
  box.type='checkbox';box.checked=!removed.has(id);
  box.setAttribute('aria-label',name);
  box.disabled=fixedItems;

  const jump=button(line,'',()=>move(next));
  jump.className='retryJump';
  add(jump,'span',labelFor(next));jump.dataset.path=id;jump.title=next.join(' / ');jump.setAttribute('aria-current',keyOf(focus)===id?'true':'false');
  if(match&&path.length)add(jump,'small',path.join(' / '));
  if(container(child))add(jump,'small',Object.keys(child).length+(Array.isArray(child)?' items':' fields')+'  ›');
  const tokens=add(label,'small','...');labels.set(id,tokens);
  function sync(){
   jump.disabled=!box.checked;
   wrap.dataset.excluded=String(!box.checked);
   if(!box.checked)tokens.textContent='0 tokens';
  }
  sync();
  box.onchange=()=>{
   if(box.checked)removed.delete(id);else removed.add(id);
   if(!box.checked&&next.every((v,i)=>focus[i]===v))focus=folder;
   sync();preview();filterTree();
   if(match)filterTree();
  };
 }
 function filterTree(){
  labels.clear();tree.replaceChildren();crumbs.replaceChildren();
  const query=search.value.trim().toLowerCase(),items=[];
  const home=button(crumbs,'All sections',()=>move([],false));
  home.disabled=!folder.length&&!query;
  if(query)add(crumbs,'small','Search results');
  else for(let i=Math.max(0,folder.length-2);i<folder.length;i++){
   const path=folder.slice(0,i+1);
   add(crumbs,'small',i>0&&i===folder.length-2?'…':'›');
   button(crumbs,labelFor(path),()=>move(path,false)).disabled=i===folder.length-1;
  }
  function find(value,path){
   for(const key of Object.keys(value)){
    const child=value[key],next=[...path,key];
    if(!query||display(value,key).toLowerCase().includes(query)||labelFor(next).toLowerCase().includes(query)||(!container(child)&&text(child).toLowerCase().includes(query)))items.push([value,key,path]);
    if(query&&container(child)&&!removed.has(keyOf(next)))find(child,next);
   }
  }
  if(!container(at(base,folder)))folder=[];
  if(query)find(base,[]);else find(at(base,folder),folder);
  const perPage=Math.max(3,Math.min(8,Math.floor(((panes.clientHeight||410)-(window.innerWidth<=740?134:185))/36)));
  pageIndex=Math.min(pageIndex,Math.max(0,Math.ceil(items.length/perPage)-1));
  for(const item of items.slice(pageIndex*perPage,(pageIndex+1)*perPage))row(tree,...item,!!query);
  pages(pager,pageIndex,items.length,perPage,n=>{pageIndex=n;filterTree();tree.scrollTop=0;});
  if(!items.length)add(tree,'p','No matching fields or values.');
  refresh();
 }
 search.oninput=()=>{pageIndex=0;filterTree();};
 function load(value){
  folder=[];focus=[];pageIndex=detailPage=0;cancel?.();session++;changes.clear();picks.clear();locks.clear();base=parse(JSON.stringify(value));removed.clear();toggle.disabled=false;search.disabled=false;search.value='';
  updatePicks();filterTree();
  validate(value);
 }
 reset.onclick=()=>{load(root);preview();setRaw(false);changePane(false);};
 input.oninput=()=>{
  try{
   if(!input.value.startsWith(prefix))throw Error();
   const value=parse(input.value.slice(prefix.length));
   if(!container(value))throw Error();
   load(value);
  }catch{
   stop();filtered=null;toggle.disabled=true;search.disabled=true;tree.replaceChildren();status.textContent='';
   error.textContent='Invalid JSON. Check the brackets, commas and quotes, or restore the original input.';
   input.setCustomValidity(error.textContent);
  }
 };
 reset.onclick();
 return Object.assign(()=>compact,{refresh});
}

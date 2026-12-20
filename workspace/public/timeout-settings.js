(function(global){
 'use strict';
 function node(tag,text,props={}){const element=document.createElement(tag);if(text)element.textContent=text;Object.assign(element,props);return element;}
 // Durations are minutes. Only these waits participate in a profile.
 const groups=[
  ['Model inactivity',['model.firstActivity','model.reasoningIdle','model.outputIdle']],
  ['Repository commands',['runner.process.wall']],
  ['Code authoring',['runner.author.wall','runner.opencode.wall']],
  ['Workflow duration',['workflow.execution']]
 ];
 const profiles=[
  ['Default','No time limit for these waits.',[0,0,0,0]],
  ['Quick','Short checks and test runs.',[2,5,15,30]],
  ['Standard','Everyday development work.',[5,10,30,120]],
  ['Extended','Slow models and longer builds.',[15,30,120,360]]
 ];
 const everyday=[
  ['AI & Models',[
   ['model.firstActivity','First response'],['model.reasoningIdle','Pause during reasoning'],
   ['model.outputIdle','Pause during output'],['model.residentIdle','Unload idle model']]],
  ['Development',[
   ['runner.author.wall','Code authoring'],['runner.opencode.wall','OpenCode session'],
   ['runner.process.wall','Repository command'],['runner.foundation.command','Validation command']]],
  ['Planning & Research',[
   ['grooming.synthesis','Story synthesis'],['grooming.splitProposal','Story splitting'],
   ['workflow.context','Planning context request'],['rag.registryWait','Document index access']]],
  ['Integrations',[
   ['workflow.execution','Entire workflow'],['workflow.http','Service request'],
   ['workflow.model','Workflow model request'],['workflow.task','Workflow task']]],
  ['System',[
   ['browser.savedResults','Wait for saved results'],['host.ollamaStartup','Ollama startup'],
   ['network.fetchConnect','Connect to a server'],['network.fetchBody','Pause during download']]]
 ];
 const units=[['Seconds',1000],['Minutes',60000],['Hours',3600000]];
 async function render(host,api,saved=false){
  host.replaceChildren();
  const choices=node('fieldset',null,{className:'profileChoices'});
  choices.append(node('legend','Choose a timeout profile'));
  const preview=node('div',null,{className:'profileExplanation',ariaLive:'polite'});
  const advanced=node('details',null,{className:'profileAdvanced'});
  const count=node('p');
  const heading=node('p','Blank fields use protected defaults where required. Reset clears all overrides, including profile limits.');
  const status=node('p','Loading timeout inventory…',{role:'status'}),search=node('input',null,{type:'search',placeholder:'Search stages, services and timeout names',ariaLabel:'Search timeouts'});
  const stage=node('select',null,{ariaLabel:'Filter timeout stage'}),form=node('form'),list=node('div'),save=node('button','Save timeouts',{type:'submit',className:'primary'}),clear=node('button','Reset timeout overrides',{type:'button'});
  const actions=node('footer',null,{className:'settingsSaveBar'});const discard=node('button','Discard',{type:'button'});
  discard.onclick=()=>render(host,api);
  actions.append(node('h3','Timeout profile'),discard,save);

  const common=node('div',null,{className:'timeoutCommon'});
  const technical=node('details',null,{className:'timeoutTechnical'});
  technical.append(node('summary','Technical settings'),heading,stage,count,list,clear);
  advanced.append(node('summary','Customize individual settings'),search,common,technical);
  host.classList.add('profileDefaultsSection');
  form.className='executionProfilePanel';
  form.noValidate=true;
  form.append(actions,choices,preview,status,advanced);
  host.append(form);
  save.disabled=discard.disabled=advanced.inert=true;
  window.AutoPMDesign?.positionSave?.(form);
  try{
   const policy=await api('settings/timeouts'),draft={...policy.values},inputs=new Map();
   const catalog=new Map(policy.fields.map(field=>[field.key,field]));
   const commonKeys=new Set(everyday.flatMap(([,items])=>items.map(([key])=>key)));
   const internal=policy.fields.filter(field=>!commonKeys.has(field.key));
   stage.append(new Option('All technical stages',''));
   for(const name of [...new Set(internal.map(f=>f.stage))].sort())stage.append(new Option(name,name));
   const unitChoice=new Map();
   const baseline={...draft};
   const editable=new Set(policy.fields.filter(f=>!f.requiredExpiry&&f.default==null).map(f=>f.key));
   const targets=groups.map(([label,keys])=>[label,keys.filter(key=>editable.has(key))]);
   const managed=new Set(targets.flatMap(([,keys])=>keys));
   const radios=[];
   function updatePreview(){
    const match=managed.size?profiles.findIndex(([, ,minutes])=>targets.every(([,keys],i)=>
     keys.every(key=>(draft[key]??0)===minutes[i]*60000))):-1;
    radios.forEach((radio,i)=>radio.checked=i===match);
    const table=node('dl');
    for(const [label,keys] of targets){
     if(!keys.length)continue;
     const values=new Set(keys.map(key=>draft[key]??0));
     const ms=draft[keys[0]];
     const value=values.size>1?'Mixed':!ms?'Unlimited':ms%60000?ms/1000+' sec':ms%3600000?ms/60000+' min':ms/3600000+' hr';
     const item=node('div');
     item.append(node('dt',label),node('dd',value));
     item.lastChild.style.whiteSpace='nowrap';
     table.append(item);
    }
    const extra=Object.keys(draft).filter(key=>!managed.has(key)).length;
    preview.replaceChildren(node('h3',profiles[match]?.[0]||'Custom limits'),
     node('p','Only these limits change. Protected limits and other settings stay unchanged.'+
      (extra?' Other overrides kept: '+extra+'.':'')),table);
   }
   profiles.forEach(([name,description,minutes])=>{
    const label=node('label',null,{className:'profileChoice'});
    const radio=node('input',null,{type:'radio',name:'timeout-profile',value:name,disabled:!managed.size});
    radios.push(radio);
    label.append(radio,node('strong',name),node('span',description));
    choices.append(label);
    radio.onchange=()=>{
     targets.forEach(([,keys],i)=>{
      for(const key of keys){
       inputs.delete(key);
       if(minutes[i])draft[key]=minutes[i]*60000;
       else delete draft[key];
       baseline[key]=draft[key];
      }
     });
     form.dataset.dirty='true';
     draw();
     status.textContent='Save Changes to apply this profile to new operations.';
    };
   });
   const showCount=visible=>{
    count.textContent=visible+' of '+internal.length+' technical settings';
    updatePreview();
   };
   const labels=new Map();
   for(const f of policy.fields){
    const key=f.stage+'|'+f.label;
    labels.set(key,(labels.get(key)||0)+1);
   }
   function drawCommon(query){
    common.replaceChildren();
    for(const [title,items] of everyday){
     const section=node('div',null,{className:'timeoutGrid'});
     for(const [key,name] of items){
      const f=catalog.get(key);
      if(!f||![title,key,name,f.label,f.stage,f.source].join(' ').toLowerCase().includes(query))continue;
      const id='timeout-'+key.replace(/[^a-z0-9]/gi,'-');
      const row=node('div',null,{className:'timeoutField'});
      const label=node('label',name,{htmlFor:id});
      const control=node('div',null,{className:'durationControl'});
      const restore=node('button',managed.has(key)&&baseline[key]!==policy.values[key]?'Use profile':'Undo edit',{type:'button',hidden:draft[key]===baseline[key]});
      restore.onclick=()=>{
       if(baseline[key]===undefined)delete draft[key];
       else draft[key]=baseline[key];
       inputs.delete(key);
       draw();
       inputs.get(key).focus();
      };
      const unit=node('select',null,{ariaLabel:name+' unit'});
      for(const [text,value] of units)unit.add(new Option(text,String(value)));
      const previous=inputs.get(key);
      const ms=draft[key]??f.default;
      const scale=previous?unitChoice.get(key):ms&&ms%3600000===0?3600000:ms&&ms%60000===0?60000:1000;
      unit.value=String(scale);
      unitChoice.set(key,scale);
      const input=previous||node('input',null,{id,type:'number',step:'any',value:draft[key]==null?'':String(draft[key]/scale)});
      inputs.set(key,input);
      const validate=()=>{
       const factor=Number(unit.value);
       const value=input.valueAsNumber*factor;
       const whole=key==='workflow.execution';
       input.placeholder=f.default?String(f.default/factor):'Unlimited';
       input.min=String((whole?1000:1)/factor);
       input.max=String((whole?2147483000:2147483647)/factor);
       input.setCustomValidity(input.value&&whole&&Math.round(value)%1000?'Enter a duration in whole seconds.':'');
      };
      validate();
      input.oninput=unit.onchange=()=>{
       unitChoice.set(key,Number(unit.value));
       validate();
       if(input.value==='')delete draft[key];
       else draft[key]=Math.round(input.valueAsNumber*Number(unit.value));
       form.dataset.dirty='true';
       restore.hidden=draft[key]===baseline[key]&&input.validity.valid;
       status.textContent='Unsaved changes.';
       updatePreview();
      };
      control.append(input,unit);
      row.append(label,control,restore);
      section.append(row);
     }
     if(section.childElementCount)common.append(node('h3',title),section);
    }
   }
   function draw(){
    const query=search.value.toLowerCase();
    const counts=new Map();
    list.replaceChildren();
    drawCommon(query);
    const fields=internal.filter(f=>(!stage.value||f.stage===stage.value)&&[f.stage,f.label,f.source,f.key].join(' ').toLowerCase().includes(query));
    if(query)technical.open=fields.length>0;
    else if(!stage.value&&common.childElementCount)technical.open=false;
    technical.hidden=Boolean(query&&!fields.length&&!stage.value);
    if(!common.childElementCount&&!fields.length)common.append(node('p','No matching timeouts.'));
    for(const f of fields)counts.set(f.stage,(counts.get(f.stage)||0)+1);
    let previous,section;
    for(const field of fields.sort((a,b)=>a.stage.localeCompare(b.stage)||a.label.localeCompare(b.label))){
     if(field.stage!==previous){const group=node('details',null,{className:'profileGroup',open:Boolean(query||stage.value)});
      section=node('div',null,{className:'settingsFields'});
      const title=node('summary',field.stage);
      title.append(node('small',String(counts.get(field.stage))));
      group.append(title,section);
      list.append(group);previous=field.stage;}
     const id='timeout-'+field.key.replace(/[^a-z0-9]/gi,'-');
     const row=node('div',null,{className:'timeoutField'});
     const label=node('label',field.label,{htmlFor:id});
     if(labels.get(field.stage+'|'+field.label)>1)label.append(node('small',field.source+':'+field.line));
     const control=node('div',null,{className:'timeoutControl'});
     const input=node('input',null,{id,type:'number',min:'0.001',max:'2147483.647',step:'any',placeholder:field.default?'Protected default '+field.default/1000+' seconds':'Unlimited',value:draft[field.key]===undefined?'':String(draft[field.key]/1000)});
     if(field.key==='workflow.execution'){input.min='1';input.step='1';input.max='2147483';}
     const cap={'opencode.inference':300,'opencode.review':1800,'opencode.assignment':3600}[field.key];
     if(cap){input.min=input.step='1';input.max=String(cap);}
     input.placeholder=field.default?String(field.default/1000):'Unlimited';
     const saved=policy.values[field.key];
     const current=saved!==undefined?'Saved '+saved/1000+' s':field.default?'Protected default '+field.default/1000+' s':'Unlimited by default';
     const details=node('details');
     const summary=node('summary',current,{id:id+'-help',title:'Show range, source and previous limit'});
     details.append(summary,node('small','Range '+input.min+' to '+input.max+' seconds. '+(field.applies||'New operations')+'.'),
      node('small','Source '+field.source+':'+field.line),node('small','Previous limit '+(field.previousExpression||'None')));
     input.setAttribute('aria-describedby',summary.id+' '+id+'-unit');
     const previousInput=inputs.get(field.key);
     if(previousInput)input.value=previousInput.value;
     inputs.set(field.key,input);
     input.addEventListener('input',()=>{
      form.dataset.dirty='true';
      if(input.value==='')delete draft[field.key];
      else draft[field.key]=Math.round(Number(input.value)*1000);
      status.textContent='Unsaved changes.';
      showCount(fields.length);
     });
     control.append(input,node('span','seconds',{id:id+'-unit'}));
     row.append(label,control,details);
     section.append(row);
    }
    showCount(fields.length);
   }
   search.oninput=()=>{stage.value='';draw();};
   stage.onchange=()=>{draw();technical.open=true;};
   clear.onclick=()=>{
    form.dataset.dirty='true';
    inputs.clear();
    for(const key of Object.keys(draft))delete draft[key];
    draw();
    status.textContent='All overrides cleared. Protected defaults remain active. Save to apply.';
   };
   form.onsubmit=async event=>{
    event.preventDefault();
    if(save.disabled)return;
    for(const [key,input] of inputs){
     if(input.validity.valid)continue;
     search.value=stage.value='';
     draw();
     advanced.open=true;
     if(!commonKeys.has(key))technical.open=true;
     inputs.get(key).closest('details').open=true;
     inputs.get(key).reportValidity();
     return;
    }
    save.disabled=choices.disabled=discard.disabled=advanced.inert=true;
    status.textContent='Saving timeout policy...';
    try{
     await api('settings/timeouts',{values:draft});
     form.removeAttribute('data-dirty');
     if(host.isConnected)await render(host,api,true);
    }catch(error){
     status.textContent='Could not save timeout policy. '+error.message;
    }finally{
     save.disabled=choices.disabled=discard.disabled=advanced.inert=false;
    }
   };
   draw();
   save.disabled=discard.disabled=advanced.inert=false;
   status.textContent=saved?'Saved for new operations.':'';
  }catch(error){status.textContent='Could not load timeouts. '+error.message;save.disabled=clear.disabled=true;const retry=node('button','Retry');retry.onclick=()=>render(host,api);host.append(retry);}
 }
 global.AutoPMTimeoutSettings={render};
})(window);

(function(global){
 'use strict';
 const schema=global.executionSettings,esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const display=(value,key)=>value==='auto'?'Automatic':typeof value==='number'?value.toLocaleString()+(key.endsWith('Tokens')?' tokens':''):String(value);
 const descriptions={Low:'Use a smaller context and one artifact worker for focused work.',Mid:'A balanced starting point for everyday planning, grooming and writing.',High:'Keep more evidence in view and request additional parallel artifact work.',Ultra:'Use the selected local model’s reported context capacity. The backend still enforces memory availability, transport deadlines and bounded recovery.'};
 const groups=[['Context and responses',key=>key.includes('Tokens')],['Research and evidence',key=>/research|Research|Source|Excerpt|Evidence|Batch/.test(key)],['Review and parallel work',()=>true]];
 function state(prefix){return document.getElementById(prefix+'profile-panel')?._profileState;}
 function markup(prefix,saved={},inherited={},project=false){
  const choice=project&&!saved.profile?(Object.keys(saved).length?'legacy':'inherit'):saved.profile||'legacy',selected=choice==='inherit'?(inherited.profile||'legacy'):choice;
  const current=schema.expand(inherited,saved),names={inherit:'Use Auto-PM default',legacy:'Existing custom settings'};
  const fieldset='<fieldset class="profileChoices"><legend>Choose a working profile</legend>'+Object.entries(schema.profiles).map(([name,p])=>'<label class="profileChoice"><input type="radio" name="'+prefix+'profile-choice" value="'+name+'" '+(selected===name?'checked':'')+' '+(choice==='inherit'?'disabled':'')+'><strong>'+name+'</strong><span>'+esc(p.label)+'</span></label>').join('')+'</fieldset>';
  const baseline=schema.expand(inherited,saved.profile?{profile:saved.profile}:{});
  const used=new Set();
  const fields=groups.map(([title,test])=>{const rows=schema.fields.filter(([key])=>!used.has(key)&&test(key));rows.forEach(([key])=>used.add(key));return '<details class="profileGroup"><summary>'+title+'</summary><div class="settingsFields">'+rows.map(([key,label,value,min,max,step])=>{
   const actual=saved[key],id=prefix+key,source=project?baseline[key]:current[key],automatic=source==='auto',disabled=choice==='inherit'?' disabled':'';
   if(typeof value==='boolean')return '<label>'+esc(label)+'<select data-execution-setting="'+key+'" id="'+id+'"'+disabled+'><option value="">Follow profile ('+(source?'On':'Off')+')</option><option value="true" '+(actual===true?'selected':'')+'>On</option><option value="false" '+(actual===false?'selected':'')+'>Off</option></select></label>';
   return '<label>'+esc(label)+'<input data-execution-setting="'+key+'" id="'+id+'" type="text" inputmode="decimal" value="'+esc(actual??'')+'" placeholder="'+esc(source)+'"'+disabled+'><small>From '+esc(project&&(!saved.profile||!Object.hasOwn(schema.profiles[saved.profile],key))?'Auto-PM':names[selected]||selected)+': '+esc(source)+(automatic?' (verified at execution)':'')+'. '+min+'â€“'+max+(step?' in steps of '+step:'')+'.</small></label>';
  }).join('')+'</div></details>'}).join('');
  return '<section class="executionProfilePanel" id="'+prefix+'profile-panel" data-profile-scope="'+(project?'project':'application')+'"><header><h3>'+(project?'Feature working profile':'Default working profile')+'</h3><p>'+(project?'Use the Auto-PM default or override it for this feature. Changes apply to new runs.':'Projects inherit these defaults unless they select their own profile. Existing runs keep their saved configuration.')+'</p></header>'+
   (project?'<label class="profileInherit"><input type="checkbox" id="'+prefix+'profile-inherit" '+(choice==='inherit'?'checked':'')+'> Use Auto-PM default'+(inherited.profile?' ('+esc(inherited.profile)+')':'')+'</label>':'')+
   '<input type="hidden" id="'+prefix+'profile" value="'+esc(choice)+'">'+fieldset+'<div class="profileExplanation" aria-live="polite"><h3 data-profile-heading>'+esc(names[choice]||selected)+'</h3><p data-profile-description>'+esc(descriptions[selected]||'Your saved values are preserved. Select one of the four profiles to replace them with its defaults.')+'</p><dl>'+[['Working context','contextTokens'],['Writing context','writerContextTokens'],['Maximum response','outputTokens'],['Artifact workers','artifactWorkers']].map(([label,key])=>'<div><dt>'+label+'</dt><dd data-profile-value="'+key+'">'+esc(display(current[key],key))+'</dd></div>').join('')+'</dl></div>'+
   '<p class="profileChange" role="status" data-profile-change></p><p>First-pass story grooming uses maximum evidence budgets and the selected modelâ€™s verified context and available output capacity in every profile.</p><details class="profileAdvanced"><summary>Customize individual settings</summary><p>Blank fields follow the selected profile. Selecting a different profile clears these overrides. Automatic capacity is available for token and source budgets on local models.</p>'+fields+'</details></section>';
 }
 function bind(prefix,saved={},inherited={},project=false){
  const host=document.getElementById(prefix+'profile-panel');if(!host)return;
  host._profileState={saved,inherited,project};
  function choose(choice){const overrides=[...host.querySelectorAll('[data-execution-setting]')].some(input=>input.value!=='');if(overrides&&!confirm('Replace the current custom values with '+choice+' defaults?')){const previous=document.getElementById(prefix+'profile').value;if(project){
    document.getElementById(prefix+'profile-inherit').checked=previous==='inherit';
   }
   host.querySelectorAll('[type=radio]').forEach(input=>input.checked=input.value===previous);return;}
   const next=choice==='inherit'?{}:{profile:choice};const actions=host.querySelector(':scope > .settingsTopActions');
   host.outerHTML=markup(prefix,next,inherited,project);
   if(actions){
    const panel=document.getElementById(prefix+'profile-panel');
    panel.querySelector('header h3').remove();
    panel.prepend(actions);
   }
   bind(prefix,next,inherited,project);document.querySelector('#'+prefix+'profile-panel [data-profile-change]').textContent='Unsaved profile change. Use Save settings to apply it.';
  }
  host.querySelectorAll('[name="'+prefix+'profile-choice"]').forEach(input=>input.onchange=()=>choose(input.value));
  const inherit=document.getElementById(prefix+'profile-inherit');if(inherit)inherit.onchange=()=>choose(inherit.checked?'inherit':inherited.profile||'Mid');
  host.querySelectorAll('[data-execution-setting]').forEach(input=>input.addEventListener('input',()=>{const key=input.dataset.executionSetting,value=input.value,display=host.querySelector('[data-profile-value="'+key+'"]');if(display)display.textContent=value||'Follow profile';host.querySelector('[data-profile-change]').textContent='Unsaved custom values. Use Save settings to apply them.';}));
 }
 function collect(prefix){
  const host=document.getElementById(prefix+'profile-panel');if(!host)return null;
  const profile=document.getElementById(prefix+'profile').value;if(profile==='inherit')return {};
  const result={...(Object.hasOwn(schema.profiles,profile)?{profile}:{})};
  for(const [key,,defaultValue] of schema.fields){const input=document.getElementById(prefix+key);if(!input||input.value==='')continue;result[key]=typeof defaultValue==='boolean'?input.value==='true':input.value==='auto'?'auto':Number(input.value);}
  return schema.normalize(result);
 }
 global.executionProfileUI={markup,bind,collect};
})(globalThis);

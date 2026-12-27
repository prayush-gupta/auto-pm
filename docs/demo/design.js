// Shared by the workspace and the standalone integrations manager.
(() => {
  const root = document.documentElement;
  const themes = {quiet:'Quiet', console:'Industrial', editorial:'Editorial'};
  function syncDesk(){
    const live=/\/(live-execution|execution)(?:\/|$)/.test(location.hash);
    root.classList.toggle('updatedDesk',live);
  }
  syncDesk();
  const key = 'auto-pm.appearance.v1';
  // Adapt existing module colors once. light-dark keeps the original light value
  // when leaving Industrial, including when entering Live Execution.
  let adapted=false;
  function adaptModules(){
    if(adapted || document.readyState==='loading')return;
    adapted=true;
    function color(value,property){
      const rgb=value.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      if(!rgb&&value!=='white'&&value!=='black')return;
      const [r,g,b]=rgb?rgb.slice(1).map(Number):Array(3).fill(value==='white'?255:0);
      const brightness=.3*r+.59*g+.11*b;
      const neutral=Math.max(r,g,b)-Math.min(r,g,b)<45;
      let replacement;
      if(property==='color'){
        if(brightness>190)return;
        replacement=neutral?(brightness<75?'var(--ink)':'var(--sub)'):
          r>g&&r>b?'#ffab95':b>g?'#a6c7ff':'#83dfc0';
      }else if(property==='background-color'){
        if(brightness<175)return;
        replacement=brightness>250?'var(--surface)':r-g>12?'#422b28':g-r>14?'var(--tint)':'var(--soft)';
      }else{
        if(brightness<150)return;
        replacement='var(--edge)';
      }
      return 'light-dark('+value+', '+replacement+')';
    }
    function visit(rules){
      for(const rule of rules){
        if(rule.cssRules)visit(rule.cssRules);
        if(!rule.selectorText)continue;
        const style=rule.style;
        for(const property of [...style]){
          if(!/^(color|background-color|border-(top|bottom|left|right)-color)$/.test(property))continue;
          const replacement=color(style.getPropertyValue(property),property);
          if(replacement)style.setProperty(property,replacement,style.getPropertyPriority(property));
        }
      }
    }
    for(const sheet of document.styleSheets){
      if(!sheet.href||new URL(sheet.href).origin!==location.origin||/\/(design|live-desk)\.css/.test(sheet.href))continue;
      visit(sheet.cssRules);
    }
  }
  function apply(value) {
    root.dataset.theme = Object.hasOwn(themes,value) ? value : 'quiet';
    if(root.dataset.theme==='console')adaptModules();
    for (const button of document.querySelectorAll('[data-palette]'))
      button.setAttribute('aria-pressed',String(button.dataset.palette===root.dataset.theme));
  }
  try { apply(localStorage.getItem(key)); } catch { apply(); }
  window.addEventListener('storage', e => { if(e.key===key)apply(e.newValue); });

  function appearance(host) {
    const box=document.createElement('section');
    box.className='appearance';
    box.innerHTML='<h2>Appearance</h2><p>Choose a theme for this browser. The Live Execution monitor keeps its dark background.</p><div class="palettes"></div><small role="status"></small>';
    for(const [id,label] of Object.entries(themes)){
      const button=document.createElement('button');
      button.type='button';
      button.dataset.palette=id;
      button.innerHTML='<span aria-hidden="true"><i></i><i></i><i></i></span>'+label;
      button.onclick=()=>{
        apply(id);
        try {localStorage.setItem(key,id);box.querySelector('small').textContent=label+' saved.';}
        catch {box.querySelector('small').textContent='Browser storage unavailable. Applied for this page only.';}
      };
      box.querySelector('.palettes').append(button);
    }
    host.prepend(box);
    apply(root.dataset.theme);
  }

  function directory(host,count,canCreate,view) {
    const rows=[...host.querySelectorAll('.directoryRow')];
    const toolbar=host.querySelector('.directoryTools');
    const input=toolbar.querySelector('input');
    const filter=toolbar.querySelector('select');
    const result=host.querySelector('.directoryResult');
    function update(){
      let visible=0;
      for(const row of rows){
        row.hidden=!!((filter.value && filter.value!==row.dataset.state) ||
          !row.querySelector('a').textContent.toLowerCase().includes(input.value.trim().toLowerCase()));
        if(!row.hidden)visible++;
      }
      result.textContent=visible ? (result.closest('[data-view="Projects"]')?'':visible+' of '+count) : 'No matches. Try a different name or status.';
    }
    input.oninput=filter.onchange=update;
    if(count)update();
    else {input.hidden=filter.hidden=true;}
    const panels=[...host.querySelectorAll(':scope > [data-view]')];
    const nav=host.querySelector('.directoryNav');
    if(view==='guidance')view='guidelines';
    const slug=panel=>panel.dataset.view.toLowerCase().replaceAll(' ','-');
    const byName=name=>panels.find(panel=>panel.dataset.view===name);
    const listing=byName('Features')||byName('Projects');
    const editor=byName('New feature')||byName('New project');
    const settings=byName('Project Settings');
    const buttons=new Map();
    function select(panel,remember=true){
      if(remember&&location.hash.startsWith('#projects/')){
        const base=location.hash.split('/').slice(0,2).join('/');
        history.replaceState(history.state,'',panel===panels[0]?base:base+'/'+slug(panel));
      }
      for(const item of panels)item.hidden=item!==panel;
      for(const [item,button] of buttons)button.setAttribute('aria-pressed',String(item===panel));
      if(panel.dataset.view==='Reports')panel.dispatchEvent(new Event('showreports'));
      if(panel.dataset.view==='Integrations Manager'){
        panel.dispatchEvent(new Event('showintegrations'));
        buttons.get(panel)?.scrollIntoView({block:'nearest',inline:'nearest'});
      }
      const chat=byName('Chat');
      if(chat){
        chat.firstElementChild.classList.toggle('projectChat',panel===chat);
        if(panel===chat)chat.dispatchEvent(new Event('showchat'));
      }
    }
    function add(parent,item,label,open){
      const button=document.createElement('button');
      button.type='button';button.textContent=label;button.onclick=open;
      parent.append(button);buttons.set(item,button);
    }
    for(const panel of panels){
      if(panel===editor)continue;
      add(nav,panel,panel.dataset.view,()=>select(panel));
    }
    if(canCreate&&editor){
      const back=document.createElement('button');
      back.type='button';back.className='returnList';
      back.textContent='Back to '+listing.dataset.view;
      back.onclick=()=>{select(listing);toolbar.querySelector('button').focus();};
      editor.prepend(back);
      toolbar.querySelector('button').onclick=()=>{
        select(editor);
        editor.querySelector('.projectIdea textarea, [name=name]').focus();
      };
    }
    nav.hidden=nav.childElementCount<2;
    const legacy={foundation:'[data-shared-foundation]',connections:'.advancedWorkflows',manage:'.lifecycle'};
    const anchor=settings&&Object.hasOwn(legacy,view)?settings.querySelector(legacy[view]):null;
    select(anchor?settings:panels.find(item=>slug(item)===view)||panels[0],false);
    if(anchor){
      if(view==='connections')anchor.open=true;
      requestAnimationFrame(()=>anchor.scrollIntoView({block:'nearest'}));
    }
  }
  // A compact selector keeps all settings destinations reachable on narrow screens.
  function settingsPicker(nav){
    if(!nav||nav.previousElementSibling?.classList.contains('settingsPicker'))return;
    const controls=[...nav.querySelectorAll('button,a')];
    if(!controls.length)return;
    const picker=document.createElement('select');
    picker.className='settingsPicker';
    picker.setAttribute('aria-label',nav.getAttribute('aria-label')||'Settings section');
    for(const item of controls)picker.add(new Option(item.textContent));
    function sync(){
      for(const [index,item] of controls.entries())picker.options[index].disabled=item.disabled===true;
      picker.selectedIndex=controls.findIndex(item=>item.matches('.active,[aria-pressed=true],[aria-selected=true]'));
    }
    picker.onchange=()=>controls[picker.selectedIndex]?.click();
    nav.before(picker);
    sync();
    new MutationObserver(sync).observe(nav,{subtree:true,attributes:true,attributeFilter:['class','aria-pressed','aria-selected','disabled']});
  }
  const settingsPages=[
    ['Workspace',[
      ['users','Workspace & access','users'],['enterprise-guidelines','Enterprise guidelines','guidelines',true]
    ]],
    ['Models and knowledge',[
      ['apikeys','API keys','keys'],['services','Models and services'],['profiles','Working profiles'],['knowledge','Knowledge search','knowledge']
    ]],
    ['Operations',[
      ['integrations','Integrations Manager','integrations',true],
      ['connections','Service status'],['timeouts','Timeouts','timeouts'],['cleanup','Storage cleanup','storage']
    ]]
  ].flatMap(([group,items])=>items.map(([id,label,renderer='runtime',member=false])=>({
    id,label,group,renderer,visible:session=>session.admin||member,
    href:'#settings/'+id
  })));
  function groupSettings(nav,session,active){
    const picker=document.createElement('select');
    picker.className='settingsPicker';
    picker.setAttribute('aria-label','Settings page');
    let group;
    for(const page of settingsPages.filter(item=>item.visible(session))){
      if(group?.label!==page.group){
        group=document.createElement('optgroup');
        group.label=page.group;
        picker.append(group);
        const heading=document.createElement('span');
        heading.className='settingsCategory';
        heading.textContent=page.group;
        nav.append(heading);
      }
      const link=document.createElement('a');
      link.href=page.href;
      link.dataset.settingsSection=page.id;
      link.textContent=page.label;
      if(page.id===active){
        link.setAttribute('aria-current','page');
        link.className='active';
      }
      nav.append(link);
      group.append(new Option(page.label,page.href,false,page.id===active));
    }
    picker.onchange=()=>{
      const next=picker.value;
      picker.value=settingsPages.find(item=>item.id===active)?.href||'';
      location.assign(next);
    };
    nav.before(picker);
  }
  function startChat(host,box,intake,enterprise=false,project=false){
    const blank=host.querySelector('.blankChat');
    if(!blank||box.readOnly)return;
    const prompts=enterprise?[
      ['Compare projects','Compare delivery risks across the selected projects.'],
      ['Find decisions','Which decisions are still open across the selected projects?'],
      ['Recent changes','What changed recently across the selected projects?']
    ]:intake?[
      ['Describe a problem','People currently struggle with '],
      ['Plan a workflow','When a user starts this workflow, they need to '],
      ['Define success','This feature will be ready when ']
    ]:[
      ['Summarize scope','What is in scope for this feature?'],
      ['Find open questions','Which decisions still need my input?'],
      ['Review risks','What could block delivery of this feature?']
    ];
    blank.innerHTML='<h2>'+(enterprise?'Search across projects':intake?'What should this feature do?':project?'Ask about this project':'Ask about this feature')+'</h2><p>'+
      (intake?'Start with the people who will use it and what they need to accomplish.':'Choose a question or write your own.')+'</p>';
    for(const [label,text] of prompts){
      const button=document.createElement('button');
      button.type='button';
      button.textContent=label;
      button.onclick=()=>{
        box.setRangeText(project?text.replace("this feature","this project"):text,box.selectionStart,box.selectionEnd,'end');
        box.dispatchEvent(new Event('input',{bubbles:true}));
        box.focus();
      };
      blank.append(button);
    }
  }
  function featureNavigation(nav){
    syncDesk();
    document.getElementById('featureJump')?.remove();
    if(!nav.children.length)return;
    const order=['Live Execution','Chat','Documentation','Work Packages','Activity Log','Reports','Settings'];
    const links=[...nav.children].sort((a,b)=>order.indexOf(a.textContent)-order.indexOf(b.textContent));
    const jump=document.createElement('select');
    jump.id='featureJump';
    jump.setAttribute('aria-label','Feature section');
    jump.add(new Option('Go to section',''));
    let current='';
    const actions=new Map();
    for(const link of links){
      nav.append(link);
      if(link.matches('button')){
        const value='action-'+actions.size;
        const option=new Option(link.textContent,value);
        actions.set(value,link);
        jump.add(option);
        link.addEventListener('badgechange',()=>{option.textContent=link.textContent});
        continue;
      }
      const selected=link.classList.contains('active');
      if(selected)current=link.hash;
      if(selected)link.setAttribute('aria-current','page');
      jump.add(new Option(link.textContent,link.hash,false,selected));
    }
    jump.onchange=()=>{
      const action=actions.get(jump.value);
      if(action){
        jump.value=current;
        jump.focus();
        action.click();
      }else if(jump.value)location.hash=jump.value;
    };
    nav.before(jump);
  }
  // Keep the baseline inside the current document. Never serialize it to storage.
  function protectDrawer(dialog,reset,hasEdits){
    let baseline,trigger,busy=false;
    const snapshot=()=>JSON.stringify([...dialog.querySelectorAll('input,textarea,select')].map(field=>
      field.type==='checkbox'||field.type==='radio'?field.checked:field.value));
    const dirty=()=>dialog.open&&(hasEdits?hasEdits():snapshot()!==baseline||dialog.hasAttribute('data-imported'));
    function sync(){dialog.toggleAttribute('data-dirty',dirty());}
    function clean(){
      dialog.removeAttribute('data-imported');
      baseline=snapshot();
      sync();
    }
    function decide(discard){
      if(busy)return;
      if(!dirty())return discard();
      if(dialog.querySelector('.leavePrompt'))return;
      const focus=document.activeElement;
      const prompt=document.createElement('dialog');
      prompt.className='leavePrompt';
      prompt.setAttribute('aria-label','Discard unsaved changes?');
      prompt.innerHTML='<h3>Discard unsaved changes?</h3><p>Your edits and temporary credentials will be cleared.</p><form method="dialog"><button value="keep" autofocus>Keep editing</button><button class="danger" value="discard">Discard changes</button></form>';
      dialog.append(prompt);
      prompt.onclose=()=>{
        prompt.remove();
        if(prompt.returnValue==='discard')discard();
        else focus?.focus();
      };
      prompt.showModal();
    }
    function close(){
      dialog.removeAttribute('data-dirty');
      dialog.removeAttribute('data-imported');
      dialog.close();
      reset();
      baseline=undefined;
      if(trigger?.isConnected)trigger.focus();
      else dialog.restoreFocus?.();
    }
    dialog.addEventListener('input',sync);
    dialog.addEventListener('change',sync);
    dialog.oncancel=event=>{event.preventDefault();decide(close);};
    dialog.querySelectorAll('[data-dismiss]').forEach(button=>button.onclick=()=>decide(close));
    dialog.addEventListener('click',event=>{
      if(event.target!==dialog)return;
      const r=dialog.getBoundingClientRect();
      if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)decide(close);
    });
    const guard={
      open(){trigger=document.activeElement;clean();dialog.showModal();},
      busy(value){busy=value;dialog.toggleAttribute('data-saving',value);dialog.inert=value;},
      decide,clean,close,dirty,sync
    };
    dialog.leaveGuard=guard;
    return guard;
  }
  function positionSave(root){
    const bar=root.querySelector('.settingsSaveBar');
    if(!bar)return;
    const save=bar.querySelector('button.primary');
    if(!save)return;
    save.textContent='Save Changes';
    bar.classList.add('settingsTopActions');
    bar.parentElement.prepend(bar);
  }
  window.AutoPMDesign={positionSave,protectDrawer,featureNavigation,directory,settingsPages,groupSettings,settingsPicker,startChat};
  document.addEventListener('DOMContentLoaded',()=>{
    if(root.dataset.theme==='console')adaptModules();
    const skip=document.querySelector('.skipContent');
    if(skip)skip.onclick=e=>{e.preventDefault();document.getElementById('body').focus();};
    const heading=document.querySelector('.projectHeadingActions');
    if(heading){
      const trigger=document.createElement('button');
      trigger.id='openAppearance';
      trigger.textContent='Appearance';
      trigger.setAttribute('aria-haspopup','dialog');
      heading.prepend(trigger);
      const refresh=()=>{
        trigger.hidden=!location.hash.startsWith('#settings');
        syncDesk();
      };
      window.addEventListener('hashchange',refresh);
      refresh();
      trigger.onclick=()=>{
        const modal=document.createElement('dialog');
        modal.setAttribute('aria-label','Appearance');
        modal.className='themeDialog';
        modal.innerHTML='<form method="dialog"><button class="primary">Done</button></form>';
        document.body.append(modal);
        appearance(modal);
        modal.onclose=()=>modal.remove();
        modal.showModal();
      };
    }
    const list=document.getElementById('projectList');
    if(!list){
      const panel=document.querySelector('.planningApp #panel');
      if(panel){
        let previous;
        const background=document.querySelectorAll('body>header,body>main');
        function update(){
          if(!panel.hidden){
            previous=document.activeElement;
            panel.querySelector('#close')?.focus();
          }
          for(const part of background)part.inert=!panel.hidden;
          if(panel.hidden)previous?.focus();
        }
        new MutationObserver(update).observe(panel,{attributes:true,attributeFilter:['hidden']});
        if(!panel.hidden)update();
        panel.addEventListener('keydown',event=>{
          if(event.key==='Escape'&&!panel.querySelector('form:focus-within,textarea:focus'))panel.querySelector('#close')?.click();
        });
      }
      return;
    }
    const search=document.createElement('input');
    search.type='search';
    search.className='featureFilter';
    search.placeholder='Find a feature';
    search.setAttribute('aria-label','Filter features by name');
    const find=document.getElementById('railFind');
    search.hidden=true;
    search.id='railFeatureFilter';
    find.setAttribute('aria-controls',search.id);
    find.parentElement.after(search);
    find.onclick=()=>{
      search.hidden=!search.hidden;
      find.setAttribute('aria-expanded',String(!search.hidden));
      if(search.hidden){search.value='';filter();find.focus();}
      else search.focus();
    };
    search.onkeydown=event=>{
      if(event.key==='Escape'){event.stopPropagation();find.click();}
    };
    function filter(){
      for(const group of list.querySelectorAll('.project-section')){
        const rows=[...group.querySelectorAll('.project-row')];
        for(const row of rows)row.hidden=!row.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
        document.getElementById(group.firstElementChild.id==='activeProjects'?'activeProjectCount':'archivedProjectCount').textContent=rows.filter(row=>!row.hidden).length;
      }
      feedback.textContent=search.value.trim()&&!list.querySelector('.project-section:not([hidden]) .project-row:not([hidden])')?'No matching features':'';
    }
    const feedback=document.createElement('small');
    feedback.className='filterNotice';
    feedback.setAttribute('role','status');
    search.after(feedback);
    search.oninput=filter;
    list.querySelector('.featureSwitch').addEventListener('click',filter);
    for(const group of list.querySelectorAll('.project-list'))
      new MutationObserver(filter).observe(group,{childList:true});
  });
})();

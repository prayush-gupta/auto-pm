/* Mount with trusted renderMarkdown/renderMermaid adapters from the existing review UI. */
(function(root){
  'use strict';
  const workstreams=['frontend','backend','data','infrastructure','integration','design','quality','security'];
  function changes(before='',after=''){
    const a=before.split('\n'),b=after.split('\n');
    let start=0,end=0;
    while(start<a.length&&start<b.length&&a[start]===b[start])start++;
    while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
    return {removed:a.slice(start,a.length-end).join('\n'),added:b.slice(start,b.length-end).join('\n')};
  }
  function mount(container,model={},adapters={}){
    const doc=container.ownerDocument;
    container.replaceChildren();container.classList.add('ux-delivery');
    const listeners=[];
    function el(tag,text,parent=area){const n=doc.createElement(tag);if(text!==undefined)n.textContent=text;parent.append(n);return n;}
    function emit(name,detail){container.dispatchEvent(new doc.defaultView.CustomEvent(name,{bubbles:true,detail}));}
    function button(label,fn){const n=el('button',label);n.type='button';n.addEventListener('click',fn);listeners.push([n,fn]);return n;}
    let area=container;
    const ux=model.metadata?.ux??{};
    const required=ux.applicability==='required',excluded=ux.applicability==='not_applicable';
    const approved=model.current && model.current.revision===model.previous?.revision;
    const pending=(model.referenceInputs??Object.values(model.metadata?.bundles??{})).filter(b=>!b.approved).length;
    function part(tag,cls,parent,text){
      const node=el(tag,text,parent);node.className=cls;return node;
    }
    function drawer(title,cls,trigger){
      const panel=part('dialog','wpDrawer foundationRepoDrawer '+cls,container);
      panel.setAttribute('aria-label',title);
      const header=el('header',undefined,panel);
      el('h2',title,header);
      const close=el('button','Close',header);
      close.type='button';close.onclick=()=>panel.close();
      trigger.setAttribute('aria-haspopup','dialog');
      trigger.onclick=()=>panel.showModal();
      return panel;
    }
    const card=part('section','foundationProgressCard',container);
    const heading=part('header','foundationProgressHeader',card);
    const title=el('div',undefined,heading);
    part('span','foundationEyebrow',title,'DOCUMENTATION');
    el('h2','UX setup',title);
    const actions=part('div','foundationSetupActions',heading);
    const refs=el('button','Design references',actions);
    refs.type='button';
    const references=drawer('Design references','ux-references',refs);
    el('p','Add optional screenshots or wireframes to guide the design.',references);
    const active=model.active??true;
    const complete=Boolean((approved||excluded&&model.pastUx)&&!model.exporting&&!model.needsDraft);
    const ready=Boolean(model.current&&!model.needsDraft);
    const count=complete?3:excluded||required&&ready?2:required?1:0;
    const caption=part('div','foundationProgressCaption',card);
    el('span',count+' of 3 steps complete',caption);
    el('span',Math.round(count/3*100)+'%',caption);
    const bar=part('progress','foundationProgressBar',card);
    bar.max=3;bar.value=count;bar.setAttribute('aria-label','UX setup progress');
    const steps=part('ol','foundationSteps',card);
    const panels=[],buttons=[];
    function selectStep(index){
      panels.forEach((panel,i)=>{
        panel.hidden=i!==index;
        buttons[i].setAttribute('aria-pressed',String(i===index));
      });
      const showReview=index===2&&required&&Boolean(model.current);
      const showDraft=index===1&&active&&required&&!ready&&Boolean(model.blocker||model.current);
      adapters.showArtifacts?.(showReview||showDraft);
    }
    function step(label,status){
      const index=panels.length;
      const item=el('li',undefined,steps);
      item.setAttribute('data-state',index<count?'complete':index===count?'current':'upcoming');
      if(index===count)item.setAttribute('aria-current','step');
      const trigger=part('button','foundationStepButton',item);
      trigger.type='button';trigger.onclick=()=>selectStep(index);
      part('span','foundationStepNumber',trigger,index<count?'✓':String(index+1));
      const text=el('span',undefined,trigger);
      el('strong',label,text);el('small',status,text);
      const panel=part('section','foundationStagePanel',card);
      panel.setAttribute('aria-label',label);
      panels.push(panel);buttons.push(trigger);
      return panel;
    }
    const scope=step('Set UX scope',required?'Required':excluded?'Not applicable':'Decide if users will see a change');
    el('h3','Does this feature change what users see or do?',scope);
    if(model.locked){
      el('p',(required?'UX is required. ':'UX is not applicable. ')+(ux.reason||''),scope);
      el('p','The scope is locked because UX is approved or technical drafting has started.',scope);
    }else{
    el('p','Choose Yes to draft a written UX package. Images are optional. Choose No to record why a design is unnecessary and skip drafting.',scope);
    const form=part('form','ux-scope',scope);
    const options=el('fieldset',undefined,form);
    options.setAttribute('aria-label','UX scope');
    const why=el('label',undefined,form),captionText=el('span',undefined,why);
    const reason=el('textarea',undefined,why);reason.maxLength=8000;reason.rows=2;
    const targets=el('fieldset',undefined,form);
    el('legend','Platforms · leave blank to follow Functional requirements',targets);
    const devices=['desktop','tablet','mobile'].map(device=>{
      const label=el('label',undefined,targets);
      const box=el('input',undefined,label);box.type='checkbox';box.value=device;
      box.checked=ux.platforms?.includes(device)??false;
      el('span',device[0].toUpperCase()+device.slice(1),label);
      return box;
    });
    const system=el('input',undefined,el('label','Existing design system (optional)',targets));
    system.value=ux.designSystem||'';system.maxLength=300;
    const footer=part('div','foundationProgressActions',form);
    const save=part('button','primary',footer);save.type='submit';
    let selected=ux.applicability;
    const drafts=new Map([[selected,ux.reason??'']]);
    function choose(value){
      drafts.set(selected,reason.value);
      selected=value;
      why.hidden=!value;
      targets.hidden=value!=='required';
      reason.required=value==='not_applicable';
      reason.value=drafts.get(value)??'';
      captionText.textContent=reason.required?'Why is UX unnecessary?':'Platforms and design requirements (optional)';
      reason.placeholder=reason.required?'For example, this only updates a background job.':'Web, mobile or tablet? Include interactions, layout and accessibility needs.';
      save.textContent=reason.required?'Save scope':'Save and continue';
      save.disabled=!value;save.toggleAttribute('data-unavailable',!value);
    }
    for(const [key,name,hint] of [
      ['required','Yes, UX is required','New or updated screens, navigation or interactions.'],
      ['not_applicable','No, skip UX review','Only internal services or data processing change.']
    ]){
      const label=el('label',undefined,options),radio=el('input',undefined,label);
      radio.type='radio';radio.name='scope';radio.value=key;radio.required=true;
      radio.checked=selected===key;
      radio.onchange=()=>choose(key);
      const copy=el('span',undefined,label);
      el('strong',name,copy);el('small',hint,copy);
    }
    reason.value=ux.reason??'';choose(selected);
    reason.oninput=()=>reason.setCustomValidity('');
    form.onsubmit=e=>{
      e.preventDefault();
      if(!selected)return;
      if(reason.required&&!reason.value.trim()){
        reason.setCustomValidity('Explain why the feature needs no UX review.');reason.reportValidity();return;
      }
      emit('ux-delivery:decisions',{ux:{applicability:selected,reason:reason.value.trim(),
        platforms:devices.filter(box=>box.checked).map(box=>box.value),designSystem:system.value.trim()}});
    };
    }
    const draft=step('Generate UX package',excluded?'Skipped':ready?'Draft ready':!required?'Draft the written specification':model.busy?'In progress':model.functionalExport?'Functional approved':!active?'Waiting for Functional':'Next action');
    area=draft;
    const early=!active&&!model.pastUx;
    const prerequisite=()=>{
      if(model.functionalExport){
        el('h3','Functional approved');
        el('p',model.busy?'Publishing Functional pages. UX drafting will be available when publishing finishes.':
          'Publishing has not finished. Use Resume Publishing above to retry. Your approval is saved.');
        return;
      }
      el('p','Complete Functional documentation first. Return to UX when the functional pages are approved.');
      if(adapters.openFunctional)button('Open Functional',adapters.openFunctional).className='primary';
    };
    el('h3',excluded?'No draft needed':ready?'Revision '+model.current.revision+' is ready':'Generate the UX package');
    if(excluded||ready){
      el('p',excluded?'Your scope decision skips design generation. Confirm the decision in step 3.':'The draft is saved. Check it against the requirements before approval.');
      button('Go to review',()=>selectStep(2)).className='primary';
    }else if(!required){
      el('p','Choose whether this feature needs a design before generating a draft.');
      button('Set UX scope',()=>selectStep(0)).className='primary';
    }else if(early)prerequisite();
    else{
      el('p','Generate the brief and five editable views from the approved Functional requirements. Completed views are saved individually.');
      if(pending)el('p','You have references awaiting review. Open Design references to check them before drafting.');
      if(model.blocker)el('p',model.blocker);
      else if(model.busy)el('p','Drafting is in progress. The review step opens when the draft is ready.');
      else if(adapters.generate){
        const generate=button('Generate UX package',adapters.generate);
        generate.className='primary';generate.setAttribute('data-ux-generate','');
      }
    }
    const review=step('Review and approve',complete?'Complete':model.exporting?'Publishing':count===2?'Your decision':'Check the design before Technical');
    selectStep(Math.min(count,2));
    area=review;
    const design=model.design;
    let reviewActions;
    const flagged=ref=>Boolean(ref.quality?.defects?.length);
    if(!excluded&&model.current&&design){
      const done=design.kinds.filter(k=>design.outputs[k]?.length);
      const gallery=part('div','uxGallery',review);
      const head=part('div','uxGalleryHead',gallery);
      el('h3','Design gallery',head);
      reviewActions=part('div','uxReviewActions',head);
      const stage=container.parentElement?.querySelector('.artifactStage');
      const pageActions=stage?.querySelector('.artifactStageHeader .artifactActions');
      if(pageActions){
        reviewActions.append(pageActions);
        stage.classList.add('uxAdditionalPages');
        const heading=stage.querySelector('.artifactStageHeader h2');
        if(heading)heading.textContent='Additional pages';
      }
      const available=design.available&&design.configured;
      if(!complete&&!model.exporting){
        if(available&&done.length<design.kinds.length)el('p','Images are optional. Approve the current package or generate more views.');
        if(!available)el('p','Images are optional. You can approve the written package without enabling the design editor.');
        else {
          if(done.length<design.kinds.length&&adapters.designPackage&&!adapters.running&&!adapters.interrupted){
            const all=el('button',done.length?'Resume':'Generate',actions);
            all.type='button';all.onclick=adapters.designPackage;
            all.className='uxGenerationControl uxResumeGeneration';all.setAttribute('data-ux-generate','');
            actions.prepend(all);
          }
        }
        if(!design.managed)button(design.configured?'Change Penpot connection':'Connect Penpot',adapters.connectDesign);
      }
      {
      const findings=design.kinds.flatMap(kind=>(design.outputs[kind]??[])
        .flatMap((ref,index)=>flagged(ref)?[{kind,index,ref}]:[]));
      const issues=findings.flatMap(board=>board.ref.quality.defects.map((message,i)=>({...board,message,id:board.ref.quality.findingIds?.[i]})));
      let syncIssue,resumeIssue;
      if(issues.length&&!complete&&!model.exporting){
        const notice=part('section','uxFindings',gallery);
        notice.setAttribute('aria-label','Visual QA feedback');
        const bar=part('div','uxIssueBar',notice);
        const jump=part('button','uxIssueBoard',bar);
        const pager=part('div','uxIssuePager',bar);
        const prev=el('button','Previous',pager);
        const count=el('span','',pager);
        const next=el('button','Next',pager);
        for(const btn of [prev,next,jump])btn.type='button';
        const detail=el('p','',notice);
        detail.setAttribute('aria-live','polite');
        let current=0;
        const controls=part('div','uxIssueActions',notice);
        const dismiss=el('button','Dismiss',controls);
        const fix=part('button','primary',controls,'Fix issue');
        dismiss.type=fix.type='button';
        fix.disabled=!available||!adapters.design;
        fix.onclick=()=>{
          const {kind,index,ref,message}=issues[current];
          return adapters.design(kind,{findingOnly:true,target:index,base:ref.bundleHash,baseTag:ref.tag,
            changes:'Fix only this visual issue and preserve unrelated content and layout: '+message});
        };
        dismiss.onclick=()=>adapters.dismissFinding(issues[current].id,current);
        resumeIssue=()=>openIssue(Math.min(model.resumeFinding,issues.length-1));
        function display(index){
          current=index;
          const issue=issues[index];
          dismiss.disabled=!adapters.dismissFinding||!issue.id;
          jump.textContent=issue.kind+' · '+issue.ref.title;
          count.textContent='Issue '+(index+1)+' of '+issues.length;
          detail.textContent=issue.message;
          prev.disabled=index===0;
          next.disabled=index===issues.length-1;
        }
        function openIssue(index){
          display(index);
          const issue=issues[index];
          selections.set(issue.kind,issue.index);
          show(issue.kind);
        }
        prev.onclick=()=>openIssue(current-1);
        next.onclick=()=>openIssue(current+1);
        jump.onclick=()=>openIssue(current);
        syncIssue=(kind,index)=>{
          const matches=item=>item.kind===kind&&item.index===index;
          if(!matches(issues[current])){
            const first=issues.findIndex(matches);
            if(first>=0)display(first);
          }
        };
        display(0);
      }
      const tabs=part('div','penpotViews',gallery);
      tabs.setAttribute('role','group');tabs.setAttribute('aria-label','Gallery categories');
      const spec=part('div','uxSpec',gallery);
      const documentPane=part('div','uxDocumentPane',spec);
      const documentInfo=part('div','uxInspector',spec);
      part('div','uxKicker',documentInfo,'Written specification');
      el('h4','Revision '+model.current.revision,documentInfo);
      const source=container.parentElement?.querySelector('[data-artifact-page="ux/package"]');
      if(source?.querySelector('.artifactDocument')){
        source.open=true;
        documentPane.append(source);
        const status=source.querySelector('.artifactStatus');
        if(status)documentInfo.append(status);
        const comment=source.querySelector('textarea[data-comment]'),redraft=source.querySelector('[data-redraft]');
        if(comment&&redraft){
          const form=part('div','uxFeedback',documentInfo);
          comment.placeholder='Describe changes to the specification';
          redraft.textContent='Request redraft';
          redraft.classList.add('primary');
          form.append(comment.closest('label')||comment,redraft);
        }
      }else{
        const body=part('div','artifactDocument',documentPane);
        if(adapters.renderMarkdown)adapters.renderMarkdown(body,model.current.body??'');
        else el('pre',model.current.body??'',body);
        adapters.renderMermaid?.(body);
      }
      const panel=part('div','penpotPreview',gallery);
      function showPrototype(){
        const info=design.prototype??{versions:[],missing:design.kinds.filter(k=>!design.outputs[k]?.length)};
        const stage=part('section','uxStage',panel);
        const side=part('aside','uxInspector',panel);
        const job=adapters.prototypeJob;
        const pending=job&&job.state!=='completed';
        const latest=info.versions.at(-1);
        el('h4',pending?(job.state==='queued'?'Generating prototype':'Generation interrupted'):
          info.stale?'Design changed':latest?'Unverified preview':info.missing.length?'Designs needed':'Ready to generate',side);
        if(info.missing.length)el('p',info.missing.join(', '),side);
        if(job?.failure&&pending)el('p',job.failure,side);
        if(!info.missing.length&&adapters.generatePrototype){
          const feedback=latest?el('textarea',undefined,side):null;
          if(feedback){feedback.placeholder='Describe a change';feedback.maxLength=2000;feedback.setAttribute('aria-label','Prototype feedback');}
          const generate=el('button',latest?'Regenerate prototype':'Generate prototype',side);
          generate.className='primary';generate.type='button';
          generate.onclick=()=>adapters.generatePrototype(feedback?.value||'');
        }
        if(!latest){
          part('p','uxPrototypeMessage',stage,pending?'Preview will open after startup checks.':'Prototype generation is optional for UX approval.');
          return;
        }
        const bar=part('div','uxBoardBar prototypeTools',stage);
        const canvas=part('section','uxPrototypeCanvas',stage);
        const status=el('p','',side);status.setAttribute('role','status');
        const details=el('details',undefined,side);
        el('summary','Diagnostics',details);
        const diagnostics=el('p','',details);
        function select(name,items,parent=bar){
          const node=el('select',undefined,parent);
          node.setAttribute('aria-label',name);
          for(const item of items)el('option',item,node);
          return node;
        }
        const history=select('Version',info.versions.map((v,i)=>'Version '+(i+1)),side);
        const preferred=info.versions.findLastIndex(v=>!v.archived&&!v.stale&&v.state==='verified');
        history.selectedIndex=preferred>=0?preferred:Math.max(0,info.versions.findLastIndex(v=>!v.archived));
        const lifecycle=adapters.prototypeHistory?el('button','',side):null;
        const size=select('Viewport',['Desktop','Tablet','Mobile']);
        for(const opt of size.options){opt.value=opt.textContent;opt.textContent+=' width';}
        size.onchange=()=>{canvas.dataset.viewport=size.value;};size.onchange();
        const role=select('Role',[]),scenario=select('Scenario',[]);
        const commands=part('div','previewCommands',bar);
        function tool(label,path,fn){
          const n=el('button',undefined,commands);n.type='button';n.onclick=fn;
          n.title=label;n.setAttribute('aria-label',label);
          const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
          for(const [key,value] of Object.entries({width:18,height:18,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':true})){
            svg.setAttribute(key,value);
          }
          const icon=doc.createElementNS(svg.namespaceURI,'path');
          icon.setAttribute('d',path);svg.append(icon);n.append(svg);
          svg.style.display='block';
          return n;
        }
        tool('Reload','M20 10a8 8 0 1 0 0 5M20 4v6h-6',()=>send('reload'));
        tool('Reset data','M3 10a9 9 0 1 1 1 7M3 4v6h6M12 7v5l3 2',()=>send('reset'));
        const expand='M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5';
        const full=tool('Full screen',expand,()=>doc.fullscreenElement?doc.exitFullscreen():stage.requestFullscreen());
        stage.onfullscreenchange=()=>{
          const active=doc.fullscreenElement===stage;
          full.title=active?'Exit full screen':'Full screen';
          full.setAttribute('aria-label',full.title);
          full.querySelector('path').setAttribute('d',active?'M4 9h5V4M15 4v5h5M4 15h5v5M15 20v-5h5':expand);
        };
        let generation,version,seq=0;
        async function send(action){
          const token=++seq;
          const fields=Object.fromEntries(Array.from(canvas.querySelectorAll('input:not([type=radio]),input:checked,textarea'),n=>[n.name,n.value]));
          if(action==='reset'||action==='reload'){generation=undefined;canvas.replaceChildren();}
          canvas.inert=true;status.textContent='Starting isolated preview…';
          try{
            const out=await adapters.preview(version.id,{generation,role:role.value,scenario:scenario.value,action,fields:action==='reset'?{}:fields});
            if(token!==seq)return;
            generation=out.generation;
            canvas.replaceChildren();
            const board=design.outputs.UI?.find(ref=>ref.spec?.title===out.title)?.spec;
            canvas.style.removeProperty('--preview-accent');
            if(/^#[0-9a-f]{6}$/i.test(board?.accent))canvas.style.setProperty('--preview-accent',board.accent);
            canvas.scrollTop=0;
            el('h2',out.title,canvas);
            if(board?.subtitle)el('p',board.subtitle,canvas);
            for(const section of out.sections){
              if(section.heading==='Explore'&&section.controls.every(c=>c.role==='secondary')){
                const menu=select('Navigate to screen',['Go to screen...',...section.controls.map(c=>c.label)],canvas);
                menu.options[0].disabled=true;
                menu.onchange=()=>send(menu.value);
                continue;
              }
              const group=el('section',undefined,canvas);
              el('h3',section.heading,group);
              for(const c of section.controls){
                if(['action','secondary'].includes(c.role)){
                  const b=el('button',c.label,group);b.type='button';b.onclick=()=>send(c.label);
                  if(c.role==='action'&&!group.querySelector('button.primary'))b.className='primary';
                }else if(['choice','selected'].includes(c.role)){
                  const label=el('label','',group);
                  label.className='uxPrototypeChoice';
                  const radio=el('input',undefined,label);
                  radio.type='radio';radio.name=section.heading;radio.value=c.label;
                  radio.checked=c.role==='selected';
                  label.append(doc.createTextNode(c.label));
                }else if(['summary','notice'].includes(c.role)){
                  const row=el('p',c.label,group);el('strong',c.value,row);
                }else{
                  const label=el('label',c.label,group);
                  const input=el(c.role==='textarea'?'textarea':'input',undefined,label);
                  if(c.role!=='textarea')input.type=c.role==='field'?'text':c.role;
                  input.name=c.label;input.value=c.value;
                }
              }
            }
            status.textContent=(version.stale?'Outdated inputs. ':'')+'Synthetic data · Functional and visual verification pending';
          }catch(error){if(token===seq)status.textContent='Preview unavailable. '+error.message;}
          finally{if(token===seq)canvas.inert=false;}
        }
        history.onchange=()=>{
          version=info.versions[history.selectedIndex];
          if(lifecycle){
            lifecycle.textContent=version.archived?'Restore version':'Archive version';
            lifecycle.onclick=()=>adapters.prototypeHistory(version.id,version.archived?'restore':'archive',info.sequence);
          }
          if(version.archived){
            ++seq;canvas.replaceChildren();canvas.inert=true;bar.inert=true;
            diagnostics.textContent=version.build;status.textContent='Archived version';return;
          }
          bar.inert=false;
          diagnostics.textContent=[version.stale?'Outdated inputs':'',version.build,version.image,version.feedback].filter(Boolean).join(' · ');
          for(const [node,values] of [[role,version.roles],[scenario,version.scenarios]]){
            node.replaceChildren();for(const value of values)el('option',value,node);
            node.onchange=()=>send('reload');
          }
          send('reload');
        };
        history.onchange();
      }
      const categories=['Specification',...design.kinds,'Prototype'];
      const selections=new Map(),drafts=new Map();
      function show(kind){
        panel.replaceChildren();
        for(const [i,tab] of Array.from(tabs.children).entries())tab.setAttribute('aria-pressed',String(categories[i]===kind));
        spec.hidden=kind!=='Specification';panel.hidden=!spec.hidden;
        if(!spec.hidden)return;
        if(kind==='Prototype')return showPrototype();
        area=panel;
        const files=design.outputs[kind]??[];
        let currentIndex=selections.get(kind)??0;
        const stage=part('div','uxStage',panel);
        const tools=part('div','uxBoardBar',stage);
        const aside=part('div','uxInspector',panel);
        const info=part('div','uxBoardInfo',aside);
        const links=part('div','uxBoardLinks',aside);
        let restore=()=>{};
        area=stage;
        if(!files.length)el('p','No '+kind.toLowerCase()+' exported for revision '+model.current.revision+'.');
        function preview(ref,parent){
          const image=el('img',undefined,parent);
          image.alt=ref.title;image.loading='lazy';image.src=adapters.resolveReference(ref);
          image.onerror=()=>image.replaceWith(doc.createTextNode('Preview unavailable. Refresh from Penpot.'));
          return image;
        }
        if(files.length){
          const select=el('select',undefined,tools);select.setAttribute('aria-label','Screen');
          for(const ref of files)el('option',(flagged(ref)?'! QA feedback · ':'')+ref.title,select);
          select.selectedIndex=currentIndex;
          const nav=part('div','uxPager',tools);
          const prev=el('button','‹',nav),position=el('span','',nav),next=el('button','›',nav);
          position.setAttribute('aria-live','polite');
          const visible=()=>Array.from(select.options).map((o,i)=>o.hidden?-1:i).filter(i=>i>=0);
          for(const [btn,delta] of [[prev,-1],[next,1]]){
            btn.type='button';btn.setAttribute('aria-label',delta<0?'Previous board':'Next board');
            btn.onclick=()=>{const ids=visible();select.selectedIndex=ids[ids.indexOf(currentIndex)+delta];render();};
          }
          const canvas=part('div','uxCanvas',stage);
          const footer=part('div','uxCanvasBar',stage);
          const full=el('a','Full size ↗',footer);full.target='_blank';full.rel='noopener';
          const render=()=>{
            canvas.replaceChildren();info.replaceChildren();links.replaceChildren();
            currentIndex=select.selectedIndex;
            selections.set(kind,currentIndex);
            const ids=visible(),idx=ids.indexOf(currentIndex);
            prev.disabled=idx===0;next.disabled=idx===ids.length-1;
            position.textContent=(idx+1)+' / '+ids.length;
            const ref=files[currentIndex],q=ref.quality;
            part('div','uxKicker',info,'Board details');
            el('h4',ref.title,info);
            part('div','uxMeta',info,[ref.spec?.device,q?.width&&q.width+' × '+q.height+' px'].filter(Boolean).join(' · '));
            info.classList.toggle('uxFlagged',flagged(ref));
            select.classList.toggle('uxFlagged',flagged(ref));
            if(q?.method||flagged(ref))part('span','uxVerdict'+(flagged(ref)?' needsReview':''),info,flagged(ref)?'QA feedback':q.hasDismissals?'Feedback dismissed':q.method==='visual review'?'Visual review passed':'Image checked');
            if(syncIssue)syncIssue(kind,currentIndex);
            else for(const issue of q?.defects||[])el('p',issue,info);
            const image=preview(ref,canvas);
            full.href=image.src;
            if(ref.teamId){
              const edit=el('a','Open in Penpot ↗',links);
              edit.href='https://service.invalid:'+(Number(design.editorPort)||9001)+'/?'+new URLSearchParams({screen:'workspace','file-id':ref.fileId,'page-id':ref.pageId,'team-id':ref.teamId});
              edit.target='_blank';edit.rel='noopener';
            }
            restore();
          };
          const platforms=[...new Set(files.map(ref=>ref.spec?.device).filter(Boolean))];
          if(platforms.length>1){
            const platform=el('select',undefined,tools);tools.insertBefore(platform,nav);platform.setAttribute('aria-label','Platform');
            el('option','All platforms',platform);
            for(const name of platforms)el('option',name,platform);
            platform.onchange=()=>{
              const device=platforms[platform.selectedIndex-1];
              files.forEach((f,i)=>{select.options[i].hidden=Boolean(device&&f.spec?.device!==device);});
              select.selectedIndex=files.findIndex(f=>!device||f.spec?.device===device);
              render();
            };
          }
          select.onchange=render;render();area=footer;
          button('Zoom and compare',()=>{
            const dialog=el('dialog',undefined,panel);
            dialog.style.cssText='width:96vw;height:94vh;max-width:96vw;overflow:auto';
            const close=el('button','Close',dialog);close.type='button';close.onclick=()=>dialog.close();
            dialog.onclose=()=>dialog.remove();
            const zoom=el('input',undefined,dialog);zoom.type='range';zoom.min=50;zoom.max=300;zoom.value=100;zoom.setAttribute('aria-label','Zoom');
            const history=design.history?.[kind]??[];
            const versions=el('select',undefined,dialog);versions.setAttribute('aria-label','Compare with');
            el('option','Current only',versions);
            history.forEach((v,i)=>el('option','Earlier export '+(i+1),versions));
            const gallery=el('div',undefined,dialog);
            gallery.style.cssText='display:flex;align-items:flex-start;gap:12px';
            const update=()=>{
              gallery.replaceChildren();
              for(const group of [[files[select.selectedIndex]],history[versions.selectedIndex-1]].filter(Boolean)){
                const column=el('div',undefined,gallery);column.style.flex='1';column.style.minWidth='0';
                for(const ref of group){
                  el('h3',ref.title,column);
                  if(ref.quality)el('p',[ref.spec?.device,ref.quality.width+' × '+ref.quality.height,'Export decoded'].filter(Boolean).join(' · '),column);
                  preview(ref,column).style.cssText='width:100%;max-height:none';
                }
              }
            };
            gallery.style.cursor='grab';
            gallery.onpointerdown=e=>{
              if(e.pointerType!=='mouse')return;
              e.preventDefault();gallery.setPointerCapture(e.pointerId);
              gallery.onpointermove=event=>dialog.scrollBy(-event.movementX,-event.movementY);
              gallery.onlostpointercapture=()=>{gallery.onpointermove=null;};
            };
            zoom.oninput=()=>{gallery.style.width=zoom.value+'%';};
            versions.onchange=update;update();dialog.showModal();
          });
        }
        area=aside;
        if(available&&adapters.design&&done.length===design.kinds.length){
          const go=button(files.length?'Refresh from Penpot':'Create '+kind+' in Penpot',()=>adapters.design(kind));
          if(!files.length&&!adapters.designPackage)go.className='primary';go.setAttribute('data-ux-generate','');
        }
        if(files.length&&available&&adapters.design&&!complete&&(done.length===design.kinds.length||files.some(f=>f.quality?.defects?.length))){
          const form=part('div','uxFeedback',aside);
          const label=el('label','Apply feedback to',form);
          const scope=el('select',undefined,label);
          if(files.length>1)el('option','Selected board',scope).value='board';
          el('option','Entire view · '+kind,scope).value='view';
          const feedback=el('textarea',undefined,form);
          feedback.placeholder='Describe the changes you want';
          feedback.setAttribute('aria-label',feedback.placeholder);
          feedback.maxLength=2000;
          area=form;
          const key=()=>kind+':'+(scope.value==='board'?currentIndex:'all');
          const revise=button('Request changes',()=>{
            const single=scope.value==='board',ref=files[single?currentIndex:0];
            return adapters.design(kind,{...(single?{target:currentIndex}:{}),base:ref.bundleHash,baseTag:ref.tag,changes:feedback.value.trim()});
          });
          revise.className='primary';revise.setAttribute('data-ux-generate','');
          restore=()=>{feedback.value=drafts.get(key())??'';revise.disabled=!feedback.value.trim();};
          feedback.oninput=()=>{drafts.set(key(),feedback.value);revise.disabled=!feedback.value.trim();};
          scope.onchange=restore;restore();
        }
        area=review;
      }
      area=tabs;
      for(const kind of categories){
        const tab=button(kind,()=>show(kind));
        const flaggedBoards=findings.filter(item=>item.kind===kind);
        if(flaggedBoards.length){
          selections.set(kind,flaggedBoards[0].index);
          tab.classList.add('uxFlagged');
          tab.setAttribute('aria-label',kind+' has optional QA feedback');
          part('span','uxAlertIcon',tab,'!').setAttribute('aria-hidden','true');
        }
        if(!['Specification','Prototype'].includes(kind))part('span','uxTabCount',tab,String(design.outputs[kind]?.length??0));
      }
      const linked=doc.defaultView?.location?.hash.endsWith('/documentation/ux/prototype');
      if(resumeIssue&&Number.isInteger(model.resumeFinding))resumeIssue();
      else show(linked||adapters.prototypeJob&&adapters.prototypeJob.state!=='completed'?'Prototype':'Specification');
      if(linked)panel.scrollIntoView?.({block:'start'});
      area=review;
      }
      }
    if(complete){
      el('h3',excluded?'UX scope confirmed':'UX package approved');
      el('p','Continue to Technical to plan how the feature will be built.');
      if(adapters.openTechnical)button('Continue to Technical',adapters.openTechnical).className='primary';
    }else if(!count||count===1){
      el('p',count?'Generate the UX package first.':'Save the UX scope before reviewing.');
      button(count?'Go to drafting':'Set UX scope',()=>selectStep(count)).className='primary';
    }else if(early)prerequisite();
    else if(model.exporting){
      el('p','UX approval is saved. Finish publishing before moving to Technical.');
      if(adapters.publish&&!model.busy)button('Resume publishing',adapters.publish).className='primary';
    }else{
      if(excluded){
        el('h3','Confirm that no design is needed');
        el('p','Reason: '+ux.reason);
      }

      if(model.canApprove&&adapters.approve){
        const approve=button(excluded?'Confirm and skip UX':'Approve UX package',adapters.approve);
        approve.className='primary';
        approve.setAttribute('data-ux-gate','');
        if(reviewActions)actions.append(approve);
      }
      else if(model.blocker)el('p',model.blocker);
    }
    if(!excluded&&model.current&&(model.previous&&!approved||model.current.references?.length||!adapters.showArtifacts)){
    area=el('details');
    el('summary',model.previous&&!approved?'Compare revisions':'Preview revision '+model.current.revision);
    const compare=model.previous && model.previous.revision!==model.current?.revision;
    const previews=el('div');previews.className='ux-previews';
    for(const [label,pkg] of [['Previous',model.previous],['Current',model.current]]){
      if(label==='Previous'&&!compare)continue;
      const panel=el('section',undefined,previews);el('h4',label,panel);

      el('p','Revision '+pkg.revision,panel);
      const rendered=el('div',undefined,panel);
      if(adapters.renderMarkdown)adapters.renderMarkdown(rendered,pkg.body??'');else el('pre',pkg.body??'',rendered);
      // Renderer must use existing Mermaid security configuration. Never insert raw SVG/HTML here.
      if(adapters.renderMermaid)adapters.renderMermaid(rendered);
      for(const ref of pkg.references??[]){
        const target=adapters.resolveReference?.(ref);
        if(!target){el('p',ref.label??ref.path??'Reference unavailable',panel);continue;}
        const url=new URL(target,doc.baseURI);
        if(!['https:','http:'].includes(url.protocol)||url.origin!==new URL(doc.baseURI).origin){el('p','Reference preview unavailable.',panel);continue;}
        if(ref.mediaType?.startsWith('image/')){
          const img=el('img',undefined,panel);img.src=url.href;img.alt=ref.label??'Wireframe reference';
        }else{const a=el('a',ref.label??ref.path??'Open reference',panel);a.href=url.href;a.target='_blank';a.rel='noopener';}
      }
    }
    if(compare){
    const diff=changes(model.previous?.body,model.current?.body);
    const details=el('details');el('summary','Text changes',details);
    el('h4','Removed',details);el('pre',diff.removed||'None',details);
    el('h4','Added',details);el('pre',diff.added||'None',details);
    }
    }
    area=container;
    return ()=>{for(const [n,fn] of listeners)n.removeEventListener('click',fn);container.replaceChildren();};
  }
  function editPrerequisites(previous=[],{needsUx=false,needsPrototype=false}={}){
    const result=previous.filter(d=>!['ux/package','prototype'].includes(d.reference));
    for(const [reference,enabled,gate,reason] of [['ux/package',needsUx,'grooming','Approve the UX package for this story.'],['prototype',needsPrototype,'coding','Resolve the preliminary prototype input for this story.']]){
      if(enabled){const existing=previous.filter(d=>d.reference===reference);result.push(...(existing.length?existing:[{reference,gate,reason}]));}
    }
    return result;
  }
  function mountReadiness(container,{stories={},readiness={}}={}){
    const doc=container.ownerDocument;container.replaceChildren();
    function select(label,options){const wrapper=doc.createElement('label');wrapper.textContent=label;const input=doc.createElement('select');for(const [value,text] of options){const option=doc.createElement('option');option.value=value;option.textContent=text;input.append(option);}wrapper.append(input);container.append(wrapper);return input;}
    const stream=select('Filter workstream',[['','All workstreams'],...workstreams.map(v=>[v,v]),['unassigned','Unassigned']]);
    const status=select('Filter readiness',[['','All stories'],['grooming-ready','Ready for grooming'],['coding-ready','Ready for coding'],['blocked','Blocked at either step']]);
    const list=doc.createElement('div');list.setAttribute('aria-live','polite');container.append(list);
    function render(){list.replaceChildren();let count=0;
      for(const [id,state] of Object.entries(readiness)){
        const primary=stories[id]?.primaryWorkstream??'unassigned';
        if(stream.value&&stream.value!==primary)continue;
        if(status.value==='grooming-ready'&&!state.grooming.eligible||status.value==='coding-ready'&&!state.coding.eligible||status.value==='blocked'&&state.grooming.eligible&&state.coding.eligible)continue;
        const row=doc.createElement('p');row.textContent='Story '+id+' · '+primary+': grooming '+(state.grooming.eligible?'ready':'blocked')+', coding '+(state.coding.eligible?'ready':'blocked')+'. '+[...new Set([...state.grooming.blockers,...state.coding.blockers].map(b=>b.reason))].join('; ');list.append(row);count++;
      }
      if(!count){const empty=doc.createElement('p');empty.textContent='No stories match these filters.';list.append(empty);}
    }
    stream.addEventListener('change',render);status.addEventListener('change',render);render();
  }
  const api={mount,mountReadiness,editPrerequisites,changes,workstreams};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.UxDelivery=api;
})(typeof globalThis==='object'?globalThis:this);

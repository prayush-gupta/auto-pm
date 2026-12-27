'use strict';
window.renderFoundationExecution=async function(project,mount,{api,esc,state:provided}){
 clearTimeout(mount.foundationPollTimer);
 const endpoint='features/'+project.id+'/foundation-execution',state=provided||await api(endpoint);
 if(!state){mount.innerHTML='<p>Prepare this project’s reviewed Foundation migration before enabling execution.</p>';return;}
 const held=state.migration.state!=='active',candidate=state.candidate;
 const accepted=(state.validations||[]).filter(v=>v.epoch===state.epoch).at(-1);
 const expiredWaiver=state.assurance==='Waived'&&(!accepted||accepted.checks?.filter(c=>c.outcome==='product_failure').some(c=>!(state.waivers||[]).some(w=>w.epoch===state.epoch&&w.sha===accepted.sha&&w.check===c.id&&!w.invalidatedAt&&w.expiry>Date.now())));
 const ready=state.state==='Ready'&&!expiredWaiver;
 const age=at=>at===undefined?'—':Math.max(0,Math.floor((Date.now()-at)/60000))+' minutes';
 const escalationNext=e=>{const elapsed=Date.now()-e.firstRaised;if(!e.acknowledgement&&elapsed<4*3600000)return 'backup in '+Math.ceil((4*3600000-elapsed)/60000)+' minutes';if(elapsed<24*3600000)return 'administrator in '+Math.ceil((24*3600000-elapsed)/60000)+' minutes';return 'administrator follow-up';};
 const next=held?'Complete the reviewed migration or resolve its safety hold.':state.drift?.length?'Resolve the managed tracker changes before new work starts.':state.state==='Revoked'?'Review the failed evidence and approve bounded Foundation remediation.':state.state==='Building'?'Build and integrate the approved Foundation stories, then validate the complete baseline.':ready?'Eligible features can proceed through their ordinary execution gates.':'Validate the integrated Foundation baseline. Older validated bases have separate admission limits.';
 const nodes=state.nodes||[],pending=nodes.filter(n=>state.approvals[n.id]?.revision!==n.revision);
 const button=(action,label,disabled=false)=>'<button type="button" data-foundation-action="'+action+'" '+(disabled?'disabled':'')+'>'+esc(label)+'</button>';
 mount.innerHTML='<section class="foundationProgressCard foundationExecution" aria-label="Foundation execution">'+
  '<header class="foundationProgressHeader"><div><span class="foundationEyebrow">EP-00 — FOUNDATION</span><h2>Build Foundation</h2></div><strong data-foundation-state>'+esc(held?(state.migration.state==='held'?'Migration held — operator action required':'Migration '+state.migration.state):expiredWaiver?'Revalidating — waiver expired':state.state)+(ready&&!held?' — '+esc(state.assurance||'Evidence pending'):'')+'</strong></header>'+
  '<p role="status" data-foundation-message>'+esc(next)+'</p>'+
  (state.configurationBlocker?'<p role="alert">'+esc(state.configurationBlocker.reason)+'. A reachable authorized actor must be restored before dispatch.</p>':'')+
  (held?'<p><strong>New dispatch is held.</strong> Operator: '+esc(state.roles.operator.id)+'. Held for '+esc(age(state.migration.heldSince))+'. Turning off the feature flag does not release this hold.</p>':'')+
  (candidate?'<p>Current candidate: <code>'+esc(candidate.sha)+'</code>. Validation generation '+esc(candidate.generation)+'. '+(candidate.running?'Validation is running.':'')+'</p>':'<p>No candidate has been validated yet.</p>')+
  '<div class="foundationProgressActions">'+button('reconcile','Validate Foundation',held||pending.length>0)+button('publish','Publish reviewed scope',pending.length>0)+button('check-drift','Check tracker projection')+'<a href="#feature/'+esc(project.id)+'/execution">Build approved Foundation stories</a>'+button('refresh','Refresh')+'</div>'+
  '<section><h3>Scope review</h3><p>Architecture approval does not approve these packages. Review the exact scope and hard prerequisites.</p>'+nodes.map(n=>'<article class="foundationPackage"><h4>'+esc(n.id)+' — '+esc(n.title||n.kind)+'</h4><p>'+esc(n.kind)+(n.purpose?' · '+esc(n.purpose):'')+' · '+(n.receipt?'Published as #'+esc(n.receipt.trackerId):'Not published')+'</p><p>'+esc(n.scope||n.description||'Validation and evidence container')+'</p><details><summary>Prerequisites and review identity</summary><pre>'+esc(JSON.stringify({revision:n.revision,prerequisites:(state.edges||[]).filter(e=>e.consumer===n.id&&e.hard),basePolicy:n.basePolicy},null,2))+'</pre></details>'+(state.approvals[n.id]?.provenance==='human'&&state.approvals[n.id].revision===n.revision?'<p>Approved by '+esc(state.approvals[n.id].actor)+'</p>':'<button type="button" data-approve-package="'+esc(n.id)+'">Approve this exact scope</button>')+'</article>').join('')+'</section>'+
  '<section><h3>Coverage review</h3>'+(state.coverage?'<p>Architecture owner: '+esc(state.coverage.owner)+'. Technical reviewer: '+esc(state.coverage.reviewer)+'. Mutation fixtures verified.</p><details><summary>Required checks, paths and configuration</summary><pre>'+esc(JSON.stringify(state.coverage,null,2))+'</pre></details>':'<p>Reviewed coverage is required before readiness can be enabled.</p>')+
  (state.pendingCoverage?'<p>Pending coverage reviewed by '+esc(state.pendingCoverage.owner)+'. '+esc(state.pendingCoverage.policy.reviewer)+' must confirm this exact revision.</p><details><summary>Pending coverage</summary><pre>'+esc(JSON.stringify(state.pendingCoverage.policy,null,2))+'</pre></details><label>Expected suite runtime in minutes<input type="number" min="1" value="10" data-expected-runtime></label>'+button('coverage-review','Confirm coverage as technical reviewer'):'')+'</section>'+
  '<section><h3>Validated bases</h3><p>Retained-base limits: '+esc((state.retainedAgeMs??86400000)/3600000)+' hours since validation and '+esc(state.retainedCommitLimit??20)+' first-parent commits behind the integration target. Each attempt keeps its exact base.</p><ul>'+(state.validations||[]).slice(-5).reverse().map(v=>'<li><code>'+esc(v.sha)+'</code> — '+esc(v.assurance)+'; epoch '+esc(v.epoch)+(v.epoch!==state.epoch?' (historical)':'')+'; validated '+esc(age(v.at))+' ago'+(v.compatibility?'; compatible advance from recorded evidence':'')+'</li>').join('')+'</ul></section>'+
  (state.failedEvidence?'<section><h3>Failed validation evidence</h3><pre>'+esc(JSON.stringify(state.failedEvidence,null,2))+'</pre><p>Only conclusively failed required acceptance/product checks can be waived. Infrastructure and inconclusive results remain held.</p></section>':'')+
  '<section><h3>Escalations</h3><ul>'+Object.values(state.escalations||{}).filter(e=>!e.resolved).map(e=>'<li>'+esc(e.reason)+' — '+esc(e.assignee)+'; age '+esc(age(e.firstRaised))+'; next escalation: '+esc(escalationNext(e))+(e.acknowledgement?'; acknowledged by '+esc(e.acknowledgement.actor):'; awaiting acknowledgement')+(e.deliveryError?'; delivery issue: '+esc(e.deliveryError):'')+' <button type="button" data-acknowledge="'+esc(e.reason)+'">Acknowledge</button></li>').join('')+'</ul></section>'+
  (state.drift?.length?'<section><h3>Tracker drift holds admission</h3><p>Resolve the changes manually against approved scope. External edits and unowned relations are preserved.</p><pre>'+esc(JSON.stringify(state.drift,null,2))+'</pre></section>':'')+
  '<details><summary>Migration operator controls</summary><p>Checkpoint and dry-run mappings precede the 30-minute freeze. Failed or expired cutover stays visibly held.</p><label>Repair or rollback reason<textarea data-migration-reason></textarea></label>'+button('migration-freeze','Freeze prepared cohort',state.migration.state!=='prepared')+button('verify-migration','Verify mappings and tracker protection',!['frozen','active'].includes(state.migration.state))+button('migration-activate','Activate verified pilot',state.migration.state!=='frozen'||!state.migration.verified)+button('migration-repair','Prepare reviewed repair',state.migration.state!=='held')+button('migration-rollback','Record reviewed rollback')+'</details></section>';
 const advanced=document.createElement('details');advanced.innerHTML='<summary>Review delivery graph and base policies</summary><p>Import saved planning output, then review typed hard-edge evidence and each executable scope’s complete read/write paths and consumed contracts. Saving a change does not approve it.</p><button type="button" data-import-graph>Import saved planning output</button><label>Proposed scope and dependency graph<textarea data-scope-editor></textarea></label><button type="button" data-save-graph>Save graph for exact scope review</button><p role="status" data-graph-message></p>';
 mount.querySelector('.foundationExecution').append(advanced);
 advanced.querySelector('[data-scope-editor]').value=JSON.stringify({nodes:nodes.map(({receipt,integration,closed,revision,...scope})=>scope),edges:state.edges||[]},null,2);
 advanced.querySelector('[data-import-graph]').onclick=async()=>{try{const draft=await api(endpoint,{action:'draft-scope'});advanced.querySelector('[data-scope-editor]').value=JSON.stringify(draft,null,2);}catch(error){advanced.querySelector('[data-graph-message]').textContent=error.message;}};
 advanced.querySelector('[data-save-graph]').onclick=async()=>{try{const input=JSON.parse(advanced.querySelector('[data-scope-editor]').value);await api(endpoint,{action:'scope',input});await window.renderFoundationExecution(project,mount,{api,esc});}catch(error){advanced.querySelector('[data-graph-message]').textContent=error.message;}};
 const coverageEditor=document.createElement('section');mount.querySelector('.foundationExecution').append(coverageEditor);
 await window.foundationCoverageEditor(project,coverageEditor,{api,esc,state});
 if(state.failedEvidence){
  const decisions=document.createElement('details'),failed=state.failedEvidence.checks.filter(c=>c.outcome==='product_failure');
  decisions.innerHTML='<summary>Foundation owner: review failure disposition</summary><p>Remediation scope and waivers require separate explicit decisions. No scope is approved by a validation failure.</p><label>Remediation Epic reference<input data-remediation-id value="REM-'+String((state.family?.remediations?.length||0)+1).padStart(2,'0')+'"></label><label>Minimal remediation title<input data-remediation-title></label><label>Exact repair scope<textarea data-remediation-scope></textarea></label><button type="button" data-create-remediation>Propose this bounded remediation scope</button><hr><label>Conclusive failed product check<select data-waiver-check>'+failed.map(c=>'<option>'+esc(c.id)+'</option>').join('')+'</select></label><label>Waiver reason<textarea data-waiver-reason></textarea></label><label>Expires in minutes<input type="number" min="1" value="60" data-waiver-minutes></label><button type="button" data-record-waiver '+(!failed.length?'disabled':'')+'>Record explicit expiring waiver for this baseline</button><p role="status" data-disposition-message></p>';
  mount.querySelector('.foundationExecution').append(decisions);
  decisions.querySelector('[data-create-remediation]').onclick=async()=>{try{await api(endpoint,{action:'remediation',input:{id:decisions.querySelector('[data-remediation-id]').value,projectId:project.id,root:'EP-00',kind:'foundation',purpose:'remediation',executable:false,title:decisions.querySelector('[data-remediation-title]').value,scope:decisions.querySelector('[data-remediation-scope]').value}});await window.renderFoundationExecution(project,mount,{api,esc});}catch(error){decisions.querySelector('[data-disposition-message]').textContent=error.message;}};
  decisions.querySelector('[data-record-waiver]').onclick=async()=>{try{await api(endpoint,{action:'waiver',input:{check:decisions.querySelector('[data-waiver-check]').value,sha:state.failedEvidence.sha,reason:decisions.querySelector('[data-waiver-reason]').value,expiry:Date.now()+Number(decisions.querySelector('[data-waiver-minutes]').value)*60000}});await window.renderFoundationExecution(project,mount,{api,esc});}catch(error){decisions.querySelector('[data-disposition-message]').textContent=error.message;}};
 }
 if(Object.entries(state.escalations||{}).some(([reason,e])=>['validation-budget','validation-diagnosis'].includes(reason)&&!e.resolved)){
  const budget=document.createElement('details');budget.innerHTML='<summary>Foundation owner: bounded diagnosis or recovery</summary><label>Decision and evidence<textarea data-budget-reason></textarea></label><label>Additional attempts<input type="number" min="1" max="3" value="1" data-budget-attempts></label><label>Maximum duration in minutes<input type="number" min="1" max="240" value="30" data-budget-duration></label><button type="button" data-extend-budget>Authorize this bounded recovery budget</button><p role="status" data-budget-message></p>';mount.querySelector('.foundationExecution').append(budget);
  budget.querySelector('[data-extend-budget]').onclick=async()=>{try{await api(endpoint,{action:'extend-budget',input:{reason:budget.querySelector('[data-budget-reason]').value,attempts:Number(budget.querySelector('[data-budget-attempts]').value),durationMs:Number(budget.querySelector('[data-budget-duration]').value)*60000}});await window.renderFoundationExecution(project,mount,{api,esc});}catch(error){budget.querySelector('[data-budget-message]').textContent=error.message;}};
 }
 for(const node of nodes.filter(n=>n.executable&&n.receipt)){
  const article=[...mount.querySelectorAll('.foundationPackage')].find(a=>a.querySelector('h4')?.textContent.startsWith(node.id+' —'));
  const review=document.createElement('button');review.type='button';review.textContent='Review current execution criteria';article.append(review);
  review.onclick=async()=>{
   try{
    const current=await api('features/'+project.id+'/execution-context?workPackageId='+node.receipt.trackerId),dialog=document.createElement('dialog');
    dialog.innerHTML='<h2>Review executable scope</h2><p>'+esc(node.title)+'</p><ul>'+current.acceptance_criteria.map(c=>'<li>'+esc(c.id)+': '+esc(c.text)+'</li>').join('')+'</ul><label>Read/write and typed-contract base policy<textarea data-base-policy></textarea></label><label><input type="checkbox" data-complete-policy> I reviewed the exact criteria and confirm the declared scope and consumed contracts are complete.</label><p role="status" data-review-message></p><button type="button" data-confirm-execution>Approve this exact executable scope</button><button type="button" data-close>Close</button>';
    dialog.querySelector('[data-base-policy]').value=JSON.stringify(node.basePolicy||{},null,2);mount.append(dialog);dialog.showModal();
    dialog.querySelector('[data-close]').onclick=()=>dialog.remove();
    dialog.querySelector('[data-confirm-execution]').onclick=async()=>{try{const basePolicy=JSON.parse(dialog.querySelector('[data-base-policy]').value);await api(endpoint,{action:'review-executable-scope',input:{packageId:node.id,revision:current.revision,criteria:current.acceptance_criteria,basePolicy,scopeConfirmed:dialog.querySelector('[data-complete-policy]').checked}});dialog.remove();await window.renderFoundationExecution(project,mount,{api,esc});}catch(error){dialog.querySelector('[data-review-message]').textContent=error.message;}};
   }catch(error){mount.querySelector('[data-foundation-message]').textContent=error.message;}
  };
 }
 async function act(action,input){
  const notice=mount.querySelector('[data-foundation-message]');
  const previous=[...mount.querySelectorAll('button')].map(b=>[b,b.disabled]);
  try{
   for(const b of mount.querySelectorAll('button'))b.disabled=true;
   if(action!=='refresh')await api(endpoint,{action,input});
   await window.renderFoundationExecution(project,mount,{api,esc});
  }catch(error){notice.textContent=error.message;for(const [b,disabled] of previous)b.disabled=disabled;}
 }
 for(const b of mount.querySelectorAll('[data-foundation-action]'))b.onclick=()=>{
  const action=b.dataset.foundationAction,input=action==='coverage-review'?{hash:state.pendingCoverage.hash,expectedRuntimeMs:Number(mount.querySelector('[data-expected-runtime]').value)*60000}:action.startsWith('migration-')?{reason:mount.querySelector('[data-migration-reason]').value}:{};
  void act(action,input);
 };
 for(const b of mount.querySelectorAll('[data-approve-package]'))b.onclick=()=>{const n=nodes.find(n=>n.id===b.dataset.approvePackage);void act('approve',{packageId:n.id,revision:n.revision});};
 for(const b of mount.querySelectorAll('[data-acknowledge]'))b.onclick=()=>void act('acknowledge',{reason:b.dataset.acknowledge});
 const shownState=JSON.stringify(state);
 const poll=async()=>{
  if(!mount.isConnected)return;
  try{
   const latest=await api(endpoint);
   if(!mount.isConnected)return;
   if(JSON.stringify(latest)!==shownState&&!mount.querySelector('[data-foundation-updates]')){
    const update=document.createElement('div');update.setAttribute('data-foundation-updates','');update.className='foundationUpdates';
    update.innerHTML='<span>Updated results are available.</span> <button type="button">Load updated results</button>';
    update.querySelector('button').onclick=()=>void window.renderFoundationExecution(project,mount,{api,esc});
    mount.querySelector('.foundationExecution').prepend(update);
   }
  }catch(error){const notice=mount.querySelector('[data-foundation-message]');if(notice)notice.textContent='Status unavailable: '+error.message;}
  finally{if(mount.isConnected)mount.foundationPollTimer=setTimeout(poll,(window.autoPmRuntimePolicy?.foundationPollMs ?? 5000));}
 };
 mount.foundationPollTimer=setTimeout(poll,(window.autoPmRuntimePolicy?.foundationPollMs ?? 5000));
};

window.foundationCoverageEditor=async function(project,mount,{api,esc,state:provided,manifest}){
 const endpoint='features/'+project.id+'/foundation-execution',state=provided||await api(endpoint);
 if(!state)return;
 const content=manifest?.content,pending=state.pendingCoverage;
 const policy=content?{owner:state.coverage?.owner||state.roles.owner.id,reviewer:state.coverage?.reviewer||'',requirements:content.foundationRequirements,checks:content.acceptanceCriteria,mappings:content.foundationRequirements.map(r=>({requirement:r.id,checks:content.acceptanceCriteria.filter(c=>c.requirementId===r.id).map(c=>c.id),paths:content.acceptanceCriteria.filter(c=>c.requirementId===r.id&&c.type==='file').map(c=>content.files[c.file_ref])})),configuration:Object.fromEntries(['build','dependency','runtime','schema','contracts'].map(k=>[k,{paths:[],inapplicableReason:''}])),contractsComplete:false,contracts:[]}:structuredClone(state.coverage||pending?.policy||{owner:state.roles.owner.id,reviewer:'',requirements:[],checks:[],mappings:[],configuration:{}});
 delete policy.mutationEvidence;
 mount.innerHTML='<details class="foundationCoverageEditor"><summary>Architecture owner: propose reviewed coverage</summary><p>Every mandatory requirement and required check needs effective path coverage. Shared configuration needs coverage or an explicit reason. Mutations must trigger their intended requirements; an unrelated feature fixture must trigger none.</p><label>Coverage policy<textarea data-coverage-policy></textarea></label><label>Representative mutation fixtures<textarea data-coverage-fixtures placeholder="Files changed and exact expected requirement IDs"></textarea></label><button type="button" data-propose-coverage>Sign and submit exact coverage</button><p role="status" data-coverage-message></p></details>'+
 (pending&&(!manifest||pending.policy.baselineId===manifest.id)?'<section><h3>Technical coverage confirmation</h3><p>'+esc(pending.policy.reviewer)+' must confirm the exact coverage proposed by '+esc(pending.owner)+'.</p><details><summary>Review pending coverage and mutation evidence</summary><pre>'+esc(JSON.stringify(pending.policy,null,2))+'</pre></details><label>Expected suite runtime in minutes<input type="number" min="1" value="10" data-review-runtime></label><button type="button" data-confirm-coverage>Confirm exact coverage as named technical reviewer</button><p role="status" data-technical-message></p></section>':'');
 mount.querySelector('[data-coverage-policy]').value=JSON.stringify(policy,null,2);
 mount.querySelector('[data-coverage-fixtures]').value=JSON.stringify([{files:[],expected:[]},{files:['features/unrelated-fixture.txt'],expected:[]}],null,2);
 mount.querySelector('[data-propose-coverage]').onclick=async()=>{try{await api(endpoint,{action:'coverage',input:{policy:JSON.parse(mount.querySelector('[data-coverage-policy]').value),fixtures:JSON.parse(mount.querySelector('[data-coverage-fixtures]').value),...(manifest?{manifestId:manifest.id}:{})}});await window.foundationCoverageEditor(project,mount,{api,esc,manifest});}catch(error){mount.querySelector('[data-coverage-message]').textContent=error.message;}};
 const confirm=mount.querySelector('[data-confirm-coverage]');if(confirm)confirm.onclick=async()=>{try{await api(endpoint,{action:'coverage-review',input:{hash:pending.hash,expectedRuntimeMs:Number(mount.querySelector('[data-review-runtime]').value)*60000}});await window.foundationCoverageEditor(project,mount,{api,esc,manifest});}catch(error){mount.querySelector('[data-technical-message]').textContent=error.message;}};
};

'use strict';
const {isDeepStrictEqual:equal}=require('node:util');
const labels={targetArchitecture:'Proposed design',objectives:'Objectives',constraints:'Constraints',runtimes:'Runtimes',databases:'Data storage',repositoryStructure:'Engineering standards',infrastructure:'Deployment',environments:'Environments',authentication:'Authentication',authorization:'Permissions',secretReferences:'Secret references',observability:'Monitoring',uncertainties:'Open questions',commands:'Build and validation commands',files:'Repository files',targets:'Readiness targets'};
const groups={components:'Components',dataFlows:'Data flow',decisions:'Design decisions',foundationRequirements:'Foundation requirements',acceptanceCriteria:'Readiness checks'};
const fieldLabels={name:'Name',responsibility:'Responsibility',technology:'Technology',version:'Version',dependsOn:'Uses',from:'From',to:'To',description:'Transfer',title:'Decision',choice:'Choice',rationale:'Reason',alternatives:'Alternatives',componentIds:'Components',text:'Requirement',mandatory:'Mandatory',discovery:'Evidence status',remediation:'Next action',type:'Check type',required:'Required',requirementId:'Requirement',command_ref:'Command',file_ref:'File',target_ref:'Target',timeout_seconds:'Timeout',expect:'Expected result'};
function readable(value,manifest={}){
 if(typeof value==='string'){
  try{if(/^[\[{"]/.test(value.trim()))return readable(JSON.parse(value),manifest);}catch{}
  const component=manifest.components?.find(c=>c.id===value);if(component)return component.name;
  const requirement=manifest.foundationRequirements?.find(r=>r.id===value);if(requirement)return requirement.text;
  return value.replace(/\b(?:profile-)?[a-f0-9]{24,}\b/gi,'recorded architecture').replace(/_/g,' ');
 }
 if(value===undefined||value===null)return '';
 if(typeof value==='boolean')return value?'Yes':'No';
 if(Array.isArray(value))return value.map(v=>readable(v,manifest)).join('; ');
 if(typeof value==='object'){
  if(value.components&&value.deployment)return value.components.map(c=>String(c.patternId).replace(/-/g,' ')).join(' + ')+' · '+value.deployment+(value.serverless?' · serverless':'');
  return Object.entries(value).filter(([key])=>!/(?:^id$|hash|revision|evidenceIds)/i.test(key)).map(([key,v])=>(fieldLabels[key]||key.replace(/_/g,' '))+': '+readable(v,manifest)).join('; ');
 }
 return String(value);
}
function changes(before,after){
 const result=[];
 for(const [field,area] of Object.entries(labels))if(!equal(before?.[field],after[field]))result.push({area,subject:'',kind:before?'updated':'added',fields:[{label:area,before:readable(before?.[field],before),after:readable(after[field],after)}]});
 for(const [group,area] of Object.entries(groups)){
  const old=new Map((before?.[group]||[]).map(row=>[row.id,row])),next=new Map((after[group]||[]).map(row=>[row.id,row]));
  for(const id of new Set([...old.keys(),...next.keys()])){
   const a=old.get(id),b=next.get(id);if(equal(a,b))continue;
   const fields=Object.keys(fieldLabels).filter(key=>!equal(a?.[key],b?.[key])).map(key=>({label:fieldLabels[key],before:readable(a?.[key],before),after:readable(b?.[key],after)}));
   if(!fields.length)continue;
   const row=b||a,context=b?after:before;
   const subject=row.name||row.title||row.text||(group==='dataFlows'?readable(row.from,context)+' → '+readable(row.to,context):group==='acceptanceCriteria'?readable(row.requirementId,context):area);
   result.push({area,subject,kind:!a?'added':!b?'removed':'updated',fields});
  }
 }
 // Evidence hashes are internal; the recorded path is the useful review context.
 if(before&&!equal(before.evidence,after.evidence))result.push({area:'Source evidence',subject:'',kind:'updated',fields:[{label:'Source files',before:(before.evidence||[]).map(e=>e.path).join('; '),after:(after.evidence||[]).map(e=>e.path).join('; ')}]});
 return result;
}
function highlightsFor(delta){
 const highlights=[];
 const grouped=new Map();
 for(const change of delta){
  if(['Foundation requirements','Readiness checks'].includes(change.area)){
   const prior=grouped.get(change.area)||0;grouped.set(change.area,prior+1);continue;
  }
  const subject=change.subject||change.area;
  const fields=change.fields.filter(f=>f.before!==f.after&&(f.before||f.after));
  if(!fields.length)continue;
  if(change.kind==='added'||change.kind==='removed'){
   const technology=fields.find(f=>f.label==='Technology')?.after;
   highlights.push((change.kind==='added'?'Added ':'Removed ')+subject+(technology?' ('+technology+')':'')+'.');continue;
  }
  const short=fields.length===1&&fields[0].before&&fields[0].after&&fields[0].before.length<=100&&fields[0].after.length<=100;
  highlights.push(short?subject+': '+fields[0].before+' → '+fields[0].after+'.':subject+': updated '+fields.map(f=>f.label.toLowerCase()).join(', ')+'.');
 }
 for(const [area,count] of grouped)highlights.push('Updated '+count+' '+area.toLowerCase()+'.');
 return [...new Set(highlights)];
}
function build(artifacts,reviews,operations=[]){
 const entries=[],drafts=new Map(),byManifestHash=new Map();let previous=null,draft=0,previousDocuments=null,previousDocumentDraft=null;
 const sorted=[...artifacts].sort((a,b)=>new Date(a.created_at)-new Date(b.created_at)||(a.logical_id==='stack-manifest'?0:1)-(b.logical_id==='stack-manifest'?0:1)||Number(a.version)-Number(b.version)||String(a.id).localeCompare(String(b.id)));
 for(const artifact of sorted){
  if(artifact.logical_id==='stack-manifest'){
   draft++;
   const delta=changes(previous,artifact.content);
   entries.push({id:artifact.id,type:'draft',draft,at:artifact.created_at,actor:'System',title:draft===1?'First architecture draft':'Architecture draft '+draft,summary:'',highlights:previous?highlightsFor(delta):[],changes:delta});
   drafts.set(artifact.id,draft);byManifestHash.set(artifact.content_hash,draft);previous=artifact.content;
  }else if(artifact.logical_id==='foundation-documentation'){
   const number=byManifestHash.get(artifact.content.manifestHash)||draft||null;
   drafts.set(artifact.id,number);
   const pages=artifact.content.pages||{};
   const changed=Object.keys({...previousDocuments,...pages}).filter(key=>previousDocuments?.[key]!==pages[key]);
   if(!previousDocuments||number===previousDocumentDraft&&changed.length){
    entries.push({id:artifact.id,type:'documentation',draft:number,at:artifact.created_at,actor:'System',title:previousDocuments?'Review documents updated':'Review documents generated',summary:changed.length+' review document'+(changed.length===1?'':'s')+(previousDocuments?' updated.':' generated.'),documentTitles:changed,highlights:[],changes:[]});
   }
   previousDocuments=pages;previousDocumentDraft=number;
  }
 }
 for(const review of reviews){
  const record=review.detail||{};const number=(record.artifacts||[]).map(id=>drafts.get(id)).filter(Boolean).sort((a,b)=>b-a)[0]||null;
  entries.push({id:'review-'+review.id,type:record.status==='approved'?'approval':'feedback',draft:number,at:review.at,actor:review.actor,title:record.status==='approved'?'Architecture approved':'Feedback submitted',summary:readable(record.rationale),scope:record.feedbackScope==='documentation'?'Documentation formatting':'Architecture',highlights:[],changes:[]});
 }
 const preparation=new Map();
 const draftEntries=entries.filter(e=>e.type==='draft');
 for(const operation of operations){
  const at=operation.started_at||operation.dispatch_after;
  const next=draftEntries.find(e=>new Date(e.at)>=new Date(at));
  const number=next?.draft||(draft+1),group=preparation.get(number)||[];
  group.push({at,actor:operation.actor,status:operation.state,message:operation.state==='failed'?readable(operation.result?.error?.message||operation.result?.error||'Generation failed.'):operation.state==='succeeded'?'Generation completed.':operation.state==='running'?'Generation in progress.':'Waiting to start.'});preparation.set(number,group);
 }
 for(const [number,attempts] of preparation){
  attempts.sort((a,b)=>new Date(a.at)-new Date(b.at));
  const failed=attempts.filter(a=>a.status==='failed').length;
  entries.push({id:'preparation-'+number,type:'preparation',draft:number,at:attempts[0].at,actor:'System',title:'Draft '+number+' preparation',summary:attempts.length+' generation attempt'+(attempts.length===1?'':'s')+(failed?' · '+failed+' unsuccessful':''),diagnostics:attempts,highlights:[],changes:[]});
 }
 const order={preparation:0,draft:1,documentation:2,feedback:3,approval:4};
 entries.sort((a,b)=>new Date(a.at)-new Date(b.at)||order[a.type]-order[b.type]||String(a.id).localeCompare(String(b.id)));
 return {entries,draftCount:draft};
}
async function history(pool,projectId){
 const [artifacts,reviews,operations]=await Promise.all([
  pool.query(`SELECT b.* FROM pm_planning.bootstrap_artifacts b
   JOIN pm_planning.bootstrap_attempts a ON a.id=b.attempt_id JOIN pm_planning.bootstrap_runs r ON r.id=a.run_id
   WHERE r.project_id=$1 AND a.stage='architecture' AND b.logical_id IN ('stack-manifest','foundation-documentation')
   ORDER BY b.created_at,b.version,b.id`,[projectId]),
  pool.query(`SELECT id,at,actor,detail FROM pm_workspace.events WHERE project=$1 AND action='Reviewed Bootstrap stage'
   AND detail->>'gate'='bootstrap:architecture' ORDER BY at,id`,[projectId]),
  pool.query(`SELECT id,actor,state,started_at,dispatch_after,result FROM pm_workspace.lifecycle_operations
   WHERE project=$1 AND kind='project-bootstrap' AND input->>'stage'='architecture' ORDER BY coalesce(started_at,dispatch_after),id`,[projectId])
 ]);
 return build(artifacts.rows,reviews.rows,operations.rows);
}
module.exports={history,build,changes,readable,highlightsFor};

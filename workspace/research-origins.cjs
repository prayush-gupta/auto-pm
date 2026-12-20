'use strict';
const {hash}=require('./planning-modes.cjs');
const {containsCredential}=require('./guidance-reference.cjs');
const suggestions={
 design:'Compare dashboard navigation, information hierarchy, accessibility and responsive design patterns with published examples.',
 architecture:'Compare database architecture alternatives, scale limits, operational constraints and trade-offs.',
 story:'Investigate implementation edge cases, dependencies and missing acceptance criteria.',
 blocker:'Compare supported solutions and propose a resolution for this technical question.',
 qa:'Investigate testing strategies and possible causes of a failed acceptance criterion.',
 requirements:'Check requirements for missing scenarios and measurable outcomes.',
 development:'Evaluate implementation sequence, dependencies and delivery risks.',
 epic:'Identify scope gaps, dependencies and delivery risks.',
 grooming:'Investigate implementation constraints and story readiness.',
 task:'Compare approaches and verification steps for this task.',
 release:'Investigate deployment risks, validation and rollback options.',
 foundation:'Investigate foundation dependencies and architecture constraints.',
 implementation:'Compare implementation approaches and review risks.',
 general:'Investigate the available alternatives, supporting evidence and limitations.'
};
function category(key){
 if(/ux|design/i.test(key))return 'design';
 if(/adr|technical|architect|stack/i.test(key))return 'architecture';
 if(/qa|test|validation/i.test(key))return 'qa';
 if(/foundation/.test(key))return 'foundation';
 if(/deploy|release/.test(key))return 'release';
 if(/pm\/|plan/.test(key))return 'development';
 return 'requirements';
}
async function catalog(db,p,projectOnly=false){
 const result=[];
 function add(key,kind,label,text,revision,extra={}){
  if(!text||typeof text!=='string'||!label||containsCredential(text)||containsCredential(String(label)))return;
  const entry={key,kind,label:String(label).slice(0,150),text:text.slice(0,1600),truncated:text.length>1600,
   revision:hash([revision??null,text]),suggestion:suggestions[kind],...extra};
  Object.defineProperty(entry,'fullText',{value:text});
  result.push(entry);
 }
 add('general','general','General investigation',p.name);
 for(const [key,text] of Object.entries(p.workspaceGuidance||{}))add('workspace/'+key,category(key),'Workspace / '+key,text);
 for(const [key,text] of Object.entries(p.guidance||{}))add('guidance/'+key,category(key),'Project / '+key,text);
 if(projectOnly)return result;
 const c=p.content,d=c.documentation;
 add('intake','requirements','Feature objective',c.draft?.goal||d?.outline?.goal);
 for(const page of Array.isArray(c.approved)?c.approved:[])add('page/'+page.id,category(page.title),page.title,page.text,page.id);
 for(const [key,versions] of Object.entries(d?.artifacts||{})){
  const v=Array.isArray(versions)?versions.at(-1):null;
  if(v)add('doc/'+key,category(key),key+' / v'+v.version,v.body,v.version,
   {artifact:key,editable:p.state==='documentation'&&d.approved?.[key]===v.version&&v.data==null&&
    key!=='validation/report'&&!key.endsWith('.json')&&(d.status==='approved'||d.stage===3&&['generating','in_review'].includes(d.status))});
 }
 for(const [id,s] of Object.entries(c.uxDelivery?.stories||{}))
  add('ux/'+id,'design','Story design '+id,JSON.stringify({reason:s.reason,prerequisites:s.prerequisites,designReference:s.designReference}));
 for(const [id,j] of Object.entries(c.jobs||{})){
  add('job/'+id,'implementation','Implementation '+id,JSON.stringify({state:j.state,head:j.headSha,story:j.storyId}),j.id);
  for(const [i,f] of (Array.isArray(j.qa?.findings)?j.qa.findings:[]).entries())
   add('qa/'+id+'/'+i,'qa','QA finding '+id+' / '+(i+1),typeof f==='string'?f:f?.message||f?.description,j.headSha);
 }
 const foundation=await db.query(`SELECT DISTINCT ON (a.logical_id) a.logical_id,a.content_hash,a.content,t.stage
  FROM pm_planning.bootstrap_runs b JOIN pm_planning.bootstrap_attempts t ON t.run_id=b.id
  JOIN pm_planning.bootstrap_artifacts a ON a.attempt_id=t.id
  WHERE b.project_id=$1 AND t.status IN ('approved','awaiting_approval')
  ORDER BY a.logical_id,a.created_at DESC`,[p.id]);
 for(const row of foundation.rows){
  const kind={architecture:'architecture',requirements:'requirements',development_plan:'development',epic_planning:'epic'}[row.stage]||'foundation';
  add('foundation/'+row.logical_id,kind,'Foundation / '+row.logical_id,JSON.stringify(row.content),row.content_hash);
 }
 const epics=await db.query("SELECT id,epic_key,tracker_title,dev_plan_hash,tracker_lock_version FROM pm_planning.epics WHERE project_id=$1 AND state<>'rejected'",[p.id]);
 for(const e of epics.rows)add('tracker/'+e.id,'epic',e.epic_key,e.tracker_title||e.epic_key,[e.dev_plan_hash,e.tracker_lock_version],{item:e.id});
 const plans=await db.query(`SELECT s.story_key,i.story_id,i.item_hash,i.proposed_title,i.proposed_statement,i.missing_info,r.version
  FROM pm_planning.story_plan_items i JOIN pm_planning.stories s ON s.project_id=i.project_id AND s.id=i.story_id
  JOIN pm_planning.story_plans r ON r.project_id=i.project_id AND r.id=i.plan_id
  WHERE i.project_id=$1 AND r.status<>'superseded' AND s.state NOT IN ('cancelled','superseded')`,[p.id]);
 for(const s of plans.rows){
  const text=[s.proposed_title,s.proposed_statement,s.missing_info].filter(Boolean).join('\n');
  for(const kind of ['story','grooming'])add('incremental/'+kind+'/'+s.story_id,kind,s.story_key+' / '+s.proposed_title,text,
   [s.item_hash,s.version],{item:s.story_key});
 }
 const runs=await db.query(`SELECT id,revision,stage,output,EXISTS(SELECT 1 FROM pm_proposal.receipts WHERE run=r.id) AS published
  FROM pm_proposal.runs r WHERE project=$1 AND state='complete' ORDER BY id`,[p.id]);
 for(const r of runs.rows){
  for(const kind of ['epic','story','task']){
   const items=r.output?.[kind==='story'?'stories':kind+'s'];
   if(!Array.isArray(items))continue;
   for(const item of items){
    if(!item?.id)continue;
    const key=kind+'/'+r.id+'/'+item.id;
    const criteria=item.acceptanceCriteria||item.acceptance_criteria;
    const text=[item.title,item.purpose,item.outcome,item.description,item.scope,JSON.stringify(criteria)].filter(Boolean).join('\n');
    add(key,kind,item.title||key,text,r.revision,{plan:r.id,item:item.id,planRevision:r.revision,
     editable:!r.published&&((kind==='story'&&r.stage==='stories')||(kind==='epic'&&['epics','consolidation'].includes(r.stage)))&&r.output.pipeline!=='work-first-v1'});
    if(kind==='story'){
     add('groom/'+key,'grooming','Grooming / '+item.title,text,r.revision);
     for(const [i,criterion] of (Array.isArray(criteria)?criteria:[]).entries())
      add('qa/'+key+'/'+i,'qa','Criterion / '+item.title+' / '+(i+1),typeof criterion==='string'?criterion:criterion?.text,r.revision);
    }
   }
  }
 }
 const questions=await db.query("SELECT id,revision,question,requirement,state,scope FROM pm_planning.blocker_questions WHERE project_id=$1",[p.id]);
 for(const q of questions.rows)add('blocker/'+q.id,'blocker',q.question,[q.question,q.requirement].join('\n'),[q.revision,q.state,q.scope],{question:q.id,scope:q.scope,editable:['open','partial'].includes(q.state),questionRevision:q.revision});
 return result;
}
module.exports={catalog,suggestions};

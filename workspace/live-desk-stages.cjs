// Summarize workflow phases without treating planning approval as implementation completion.
const complete=new Set(['completed','complete','approved','published','succeeded','ready']);
function aggregate(stages){
 const states=stages.map(stage=>String(stage.state||'pending').toLowerCase());
 if(states.some(state=>['failed','interrupted','needs_attention','revoked'].includes(state)))return 'failed';
 if(states.includes('blocked'))return 'blocked';
 if(states.length&&states.every(state=>complete.has(state)))return 'completed';
 if(states.some(state=>['awaiting_approval','in_review'].includes(state)))return 'awaiting_approval';
 if(states.some(state=>['running','generating','exporting','building','validating','revalidating','in_progress'].includes(state)))return 'in_progress';
 if(states.some(state=>complete.has(state)))return 'in_progress';
 return 'pending';
}
function summarize(raw,{project,metrics,active=[],control='running'}){
 const content=project.content||{},f=content.foundationExecution,link=section=>'#project/'+project.id+'/'+section;
 const phase=(id,label,ids,href)=>{const parts=raw.filter(stage=>ids.includes(stage.id));return {id,label,state:aggregate(parts),detail:parts.length?parts.filter(stage=>complete.has(stage.state)).length+' of '+parts.length+' stages complete':'Not started',href:link(href)};};
 const documentation=phase('documentation','Documentation & publishing',['thesis','functional','technical','pm'],'documentation');
 const architecture=phase('foundation-design','Architecture & foundation design',['discovery','requirements','architecture','development_plan'],'foundation/architecture');
 const planning=phase('planning','Epic & story planning',['epic_planning'],'work-packages/planning');
 if(!raw.some(stage=>stage.id==='epic_planning')&&project.state==='published'&&metrics.epics_created>0&&metrics.stories_created>0)planning.state='completed';
 planning.detail=metrics.epics_created+' epics created · '+metrics.stories_created+' stories created';
 const grooming={id:'grooming',label:'Story refinement & grooming',state:metrics.stories_blocked>0?'blocked':metrics.stories_created>0&&metrics.stories_groomed>=metrics.stories_created?'completed':metrics.stories_groomed>0||active.some(item=>/groom/.test(item.agent_id||''))?'in_progress':'pending',detail:(metrics.stories_groomed??'—')+' stories groomed'+(metrics.groomed_percent!=null?' · '+metrics.groomed_percent+'% coverage':''),href:link('work-packages/tracker')};
 const foundation=phase('foundation-execution','Foundation implementation & validation',['foundation_exit'],'execution');foundation.level=1;
 if(f){foundation.state=f.state==='Ready'?'completed':f.state==='Revoked'||f.failedEvidence?'failed':f.drift?.length||f.migration?.state==='held'?'blocked':['Building','Validating','Revalidating'].includes(f.state)?'in_progress':'pending';foundation.detail='Foundation '+String(f.state||'pending').toLowerCase()+(f.assurance?' · '+f.assurance:'');}
 const runningCode=active.some(item=>item.agent_id==='runner'||/develop|qa/.test(item.agent_id||''));
 const codebase={id:'codebase-execution',label:'Product codebase delivery',level:1,state:metrics.stories_created>0&&metrics.stories_completed>=metrics.stories_created?'completed':metrics.stories_completed>0||runningCode&&foundation.state==='completed'?'in_progress':'pending',detail:metrics.stories_completed+' stories completed · '+Math.max(0,metrics.stories_created-metrics.stories_completed)+' remaining',href:link('execution')};
 const delivery={id:'execution',label:'Implementation & delivery',state:aggregate([foundation,codebase]),detail:'Foundation validation and product code delivery',href:link('execution')};
 const result=[documentation,architecture,planning,grooming,delivery,foundation,codebase];
 for(const stage of result)if(control!=='running'&&['in_progress','pending'].includes(stage.state))stage.state=control==='paused'?'paused':'interrupted';
 return result;
}
module.exports={summarize,aggregate};

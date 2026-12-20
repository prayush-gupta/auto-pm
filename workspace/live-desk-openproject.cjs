const {safeText}=require('./live-desk-contracts.cjs');
const {ingest}=require('./live-desk.cjs');
const supported={observed:'op.observed',created:'op.created',updated:'op.updated',status_changed:'op.status_changed',assignment_changed:'op.assignment_changed',relationship_changed:'op.relation_changed',relation_changed:'op.relation_changed',comment:'op.comment',deleted:'op.deleted'};
function normalize(projectId,input){
 const wp=String(input.work_package_id||'');if(!/^\d+$/.test(wp)||!Number.isSafeInteger(Number(input.lock_version))||Number(input.lock_version)<0)throw Error('Confirmed tracker identity required');
 const suffix=String(input.event_type||'observed').replace(/^work_package\./,'');
 if(!supported[suffix])return null;
 const changes=Object.entries(input.changes||{}).filter(([k])=>['subject','status','priority','assignee','parent_id','acceptance_criteria'].includes(k)).map(([k,v])=>`${k.replaceAll('_',' ')}: ${safeText(String(v.from??'Not recorded'),300)} → ${safeText(String(v.to??'Not recorded'),300)}`);
 return {event_uid:`openproject:${input.project_id}:${wp}:${input.authoritative_activity_id||input.lock_version}:${supported[suffix].replace('op.','')}`,project_id:projectId,activity_id:`openproject:${wp}:${input.lock_version}`,source:'openproject',type:supported[suffix],occurred_at:input.updated_at||input.observed_at,epic_id:input.type==='Epic'?wp:input.parent_id?String(input.parent_id):null,story_id:input.type==='User Story'?wp:null,payload:{summary:[safeText(input.subject,300),...changes].filter(Boolean).join('\n')}};
}
async function receive(pool,projectId,input){const event=normalize(projectId,input);return event?ingest(pool,event):{ignored:true};}
module.exports={normalize,receive};

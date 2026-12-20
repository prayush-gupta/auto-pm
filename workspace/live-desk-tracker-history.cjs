// Extends the existing collector's durable outbox. No second OpenProject poller.
const {safeText}=require('./live-desk-contracts.cjs'),{transaction,ingest}=require('./live-desk.cjs');
const workId=(object,key)=>String(object._links?.[key]?.href?.match(/\/(\d+)$/)?.[1]||'');
function cleanDetail(detail){
 const raw=typeof detail?.raw==='string'?detail.raw:'';
 if(/^description\b/i.test(raw))return 'Work item description changed. Review the current acceptance criteria in OpenProject.';
 if(/^(?:Subject|Status|Priority|Assignee|Assigned to|Responsible|Parent|Relation|Related|Category|Story points|Estimated time|Type|Acceptance criteria)\b/i.test(raw))return safeText(raw,1200);
 return '';
}
function journalEvents(projectId,wp,activities){
 let parent=null,kind=null,propertyRevision=-1;const result=[];
 for(const a of [...activities].sort((a,b)=>a.version-b.version)){
  if(!Number.isSafeInteger(a.version)||a.version<1||!Number.isSafeInteger(a.id))throw Error('Authoritative tracker revision missing');
  const hasProperties=(a.details||[]).length>0;if(hasProperties)propertyRevision++;
  for(const d of a.details||[]){
   if(/^type\b/i.test(d.raw||'')){const text=String(d.raw);if(/user story\s*$/i.test(text))kind='User Story';else if(/epic\s*$/i.test(text))kind='Epic';}
   if(/^parent\b/i.test(d.raw||'')){const ids=[...String(d.html||'').matchAll(/work_packages\/(\d+)/g)].map(m=>m[1]);if(ids.length)parent=ids.at(-1);else if(/removed|cleared|deleted|none/i.test(d.raw))parent=null;}
  }
  if(a.internal===true)continue;
  const details=(a.details||[]).map(cleanDetail).filter(Boolean);let comment=typeof a.comment?.raw==='string'?a.comment.raw:'';
  if(/^\s*[{[]/.test(comment)||/Traceback|\n\s+at \w|BEGIN.*PRIVATE KEY/.test(comment))comment='A technical comment was added. Review it in OpenProject.';
  else comment=safeText(comment,4000);
  const type=comment?'op.comment':a.version===1?'op.created':details.some(x=>/^status\b/i.test(x))?'op.status_changed':details.some(x=>/^(assignee|assigned to|responsible)\b/i.test(x))?'op.assignment_changed':details.some(x=>/^(parent|relation|related)\b/i.test(x))?'op.relation_changed':'op.updated';
  const revision=propertyRevision;
  result.push({event_uid:`openproject-journal:${wp.id}:${a.id}`,project_id:projectId,activity_id:hasProperties?`openproject:${wp.id}:${revision}`:`openproject:${wp.id}:comment:${a.id}`,work_package_id:String(wp.id),source:'openproject-history',type,occurred_at:a.createdAt,epic_id:kind==='Epic'?String(wp.id):kind==='User Story'?parent:null,story_id:kind==='User Story'?String(wp.id):null,producer_sequence:a.version,payload:{summary:[...details,comment].filter(Boolean).join('\n')||'A work-item revision was confirmed in the authoritative history.'}});
 }
 return result;
}
async function recover(pool,{call,projectId=null,workPackageId=null}={}){
 const job=await transaction(pool,async c=>{
  const row=(await c.query("SELECT * FROM pm_live.tracker_history_queue WHERE state='pending' AND available_at<=now() AND ($1::uuid IS NULL OR project_id=$1) AND ($2::text IS NULL OR work_package_id=$2) ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 1",[projectId,workPackageId])).rows[0];if(!row)return null;
  await c.query("UPDATE pm_live.tracker_history_queue SET state='reading',updated_at=now() WHERE project_id=$1 AND work_package_id=$2",[row.project_id,row.work_package_id]);return row;
 });if(!job)return null;
 try{
  await require('./feature-tracker-scope.cjs').assertOwned(pool,job.project_id,job.work_package_id);
  call??=require('./planning-v2/publication.cjs').client({featureId:job.project_id});
  const wp=await call('GET','/api/v3/work_packages/'+job.work_package_id);
  if(String(wp.id)!==String(job.work_package_id))throw Error('Tracker work package identity changed');
  const p=(await pool.query("SELECT coalesce(content->'openProject'->>'id',content->'settings'->>'openProjectId') AS tracker FROM pm_workspace.features WHERE id=$1",[job.project_id])).rows[0];
  const mode=(await pool.query('SELECT tracker_project_id FROM pm_planning.project_modes WHERE project_id=$1',[job.project_id])).rows[0];
  if(String(mode?.tracker_project_id||p?.tracker)!==workId(wp,'project'))throw Error('Tracker project binding changed');
  const activities=await require('./planning-v2/publication.cjs').collection(call,'/api/v3/work_packages/'+wp.id+'/activities?pageSize=100');
  // Comment-only journals do not increment OpenProject lockVersion. Verify property-history mapping.
  if(!activities.length||activities.filter(a=>(a.details||[]).length>0).length-1!==wp.lockVersion)throw Error('Tracker revision mapping changed; history requires review');
  for(const event of journalEvents(job.project_id,wp,activities))await ingest(pool,event);
  await pool.query("UPDATE pm_live.tracker_history_queue SET state=CASE WHEN requested_revision>$3 THEN 'pending' ELSE 'complete' END,attempts=0,updated_at=now() WHERE project_id=$1 AND work_package_id=$2",[job.project_id,job.work_package_id,wp.lockVersion]);
  if((await pool.query("SELECT 1 FROM pm_live.actions WHERE project_id=$1 AND id=$2 AND status<>'resolved'",[job.project_id,'tracker-history:'+wp.id])).rowCount)await ingest(pool,{event_uid:`history-recovered:${job.project_id}:${wp.id}:${wp.lockVersion}`,project_id:job.project_id,activity_id:'tracker-history:'+wp.id,source:'openproject-history',type:'blocker.resolved',payload:{action_id:'tracker-history:'+wp.id,summary:'Available work-item history was recovered from OpenProject.'}});
  return {project_id:job.project_id,work_package_id:wp.id,revisions:activities.length};
 }catch(error){
  const attempts=job.attempts+1;
  await pool.query("UPDATE pm_live.tracker_history_queue SET state='pending',attempts=$3,available_at=now()+($4*interval '1 second'),updated_at=now() WHERE project_id=$1 AND work_package_id=$2",[job.project_id,job.work_package_id,attempts,Math.min(300,2**Math.min(attempts,8))]);
  if(attempts===1)await ingest(pool,{event_uid:`history-wait:${job.project_id}:${job.work_package_id}:${job.requested_revision}`,project_id:job.project_id,activity_id:'tracker-history:'+job.work_package_id,source:'openproject-history',type:'blocker.raised',payload:{action_id:'tracker-history:'+job.work_package_id,question:'Work-item history needs recovery',context:'The current revision remains visible. Check OpenProject availability and project binding; history recovery will retry.',summary:'Some historical changes could not yet be confirmed.'}});
  console.error('Tracker history recovery pending',error.code||error.name);return {pending:true};
 }
}
async function reconcile(pool){await pool.query("UPDATE pm_live.tracker_history_queue SET state='pending',available_at=now() WHERE state='reading' AND updated_at<now()-interval '2 minutes'");}
module.exports={journalEvents,cleanDetail,recover,reconcile};

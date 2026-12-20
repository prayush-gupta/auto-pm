// Project-wide confirmed outcomes, independent of the paginated activity archive.
const pending=new WeakMap();
function summary(pool,projectId,options={}){
 // Never reuse another session's authorized transaction or injected tracker.
 const scope=require('./iam/context.cjs').storage.getStore();
 if(scope||process.env.AUTO_PM_IAM_MODE==='enforce'||Object.keys(options).length)
  return readSummary(pool,projectId,options);
 let projects=pending.get(pool);
 if(!projects){projects=new Map();pending.set(pool,projects);}
 if(!projects.has(projectId)){
  const request=readSummary(pool,projectId,options).finally(()=>projects.delete(projectId));
  projects.set(projectId,request);
 }
 return projects.get(projectId);
}
async function readSummary(pool,projectId,options){
 const saved=(await pool.query('SELECT state,content,version FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0]||{};
 const project=saved.content||{};
 const relations=(await pool.query("SELECT to_regclass('pm_planning.stories') AS stories,to_regclass('pm_planning.epics') AS epics,to_regclass('pm_live.artifact_publications') AS documents,to_regclass('pm_planning.publications') AS plans")).rows[0]||{};
 const events=(await pool.query(`SELECT DISTINCT type,work_package_id,story_id,epic_id,
   CASE WHEN work_package_id IS NULL THEN activity_id END AS activity_id,
   CASE WHEN type='artifact.published' THEN jsonb_build_object('references',functional->'references') END AS functional
   FROM pm_live.events WHERE project_id=$1 AND type IN ('op.created','artifact.published')`,[projectId])).rows;
 const stories=new Set(),epics=new Set(),documents=new Set((project.pages||[]).map(p=>p.id).filter(Boolean));
 for(const id of Object.values(project.documentation?.exports||{}))if(typeof id==='string')documents.add(id);
 for(const e of events){if(e.type==='op.created'){const id=e.work_package_id||e.activity_id?.split(':')[1];if(e.story_id===id)stories.add(id);else if(e.epic_id===id)epics.add(id);}if(e.type==='artifact.published')for(const ref of e.functional?.references||[])if(ref.kind==='outline_page')documents.add(ref.id);}
 if(relations.stories)for(const row of (await pool.query("SELECT tracker_wp_id FROM pm_planning.stories WHERE project_id=$1 AND state='created' AND tracker_wp_id IS NOT NULL",[projectId])).rows)stories.add(String(row.tracker_wp_id));
 if(relations.epics)for(const row of (await pool.query("SELECT tracker_wp_id FROM pm_planning.epics WHERE project_id=$1 AND tracker_wp_id IS NOT NULL",[projectId])).rows)epics.add(String(row.tracker_wp_id));
 if(relations.documents)for(const row of (await pool.query('SELECT DISTINCT outline_id FROM pm_live.artifact_publications WHERE project_id=$1',[projectId])).rows)documents.add(String(row.outline_id));
 if(relations.plans)for(const row of (await pool.query('SELECT outline_doc_id FROM pm_planning.publications WHERE project_id=$1 AND outline_doc_id IS NOT NULL AND last_written_at IS NOT NULL',[projectId])).rows)documents.add(String(row.outline_doc_id));
 const grooming=await require('./live-desk-grooming.cjs').coverage(projectId,project,stories,options);
 const latestStatuses=(await pool.query(`SELECT DISTINCT ON (story_id) story_id,functional->>'summary' AS summary FROM pm_live.events WHERE project_id=$1 AND type LIKE 'op.%' AND story_id IS NOT NULL AND functional->>'summary' ~* E'(^|\\n)status(:| changed| set)' ORDER BY story_id,occurred_at DESC,id DESC`,[projectId])).rows;
 const trackerStatus=row=>{const line=(row.summary||'').split('\n').find(text=>/^status(?::| changed| set)/i.test(text.trim()));return (line||'').split(/→|\bto\b/i).pop().replace(/^status\s*:\s*/i,'').replace(/[\s\"'*.]+$/g,'').replace(/^[\s\"'*]+/g,'');};
 const completedStories=latestStatuses.filter(row=>/^(closed|done|finished|completed)$/i.test(trackerStatus(row))).length;
 const blockedStories=latestStatuses.filter(row=>/^(blocked|needs clarification)$/i.test(trackerStatus(row))).length;
 const totals=(await pool.query("SELECT status,count(*)::int AS count FROM pm_live.activities WHERE project_id=$1 AND (status IN ('active','queued') OR preview<>'' OR EXISTS(SELECT 1 FROM pm_live.actions a WHERE a.project_id=pm_live.activities.project_id AND a.activity_id=pm_live.activities.activity_id AND a.status NOT IN ('resolved','superseded'))) GROUP BY status",[projectId])).rows;
 const activeActivities=(await pool.query("SELECT * FROM pm_live.activities WHERE project_id=$1 AND status='active' ORDER BY updated_at DESC LIMIT 50",[projectId])).rows;
 const watermark=(await pool.query('SELECT coalesce(max(revision),0)::text AS watermark FROM pm_live.activities WHERE project_id=$1',[projectId])).rows[0]?.watermark||'0';
 const flow=await require('./live-desk-flow.cjs').view(pool,{id:projectId,state:saved.state,version:saved.version,content:project});
 const result={watermark,flow,active_activities:activeActivities,documents_published:documents.size,stories_created:stories.size,stories_completed:completedStories,stories_blocked:blockedStories,epics_created:epics.size,stories_groomed:grooming?.count??null,groomed_percent:grooming?.percent??null,operations:Object.fromEntries(totals.map(r=>[r.status,r.count])),scope:'project',as_of:new Date().toISOString()};
 result.system_activities=(await pool.query("SELECT * FROM pm_live.activities WHERE project_id=$1 AND (status IN ('active','queued') OR updated_at>now()-interval '30 seconds') ORDER BY updated_at DESC LIMIT 100",[projectId])).rows;
 result.current_activities=await require('./live-desk-planning.cjs').current(pool,projectId);
 flow.stages=require('./live-desk-stages.cjs').summarize(flow.stages,{project:{id:projectId,state:saved.state,content:project},metrics:result,active:activeActivities,control:flow.state});
 return result;
}
module.exports={summary};

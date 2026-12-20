// Read current saved planning results rather than presenting each internal model call as work.
const {safeText}=require('./live-desk-contracts.cjs');
async function current(pool,projectId){
 const installed=(await pool.query("SELECT to_regclass('pm_proposal.runs') AS runs")).rows[0]?.runs;
 if(!installed)return [];
 const run=(await pool.query(`SELECT * FROM pm_proposal.runs WHERE project=$1 AND stage IN ('epics','consolidation')
  AND NOT(snapshot ? 'foundationReset') ORDER BY created_at DESC,id DESC LIMIT 1`,[projectId])).rows[0];
 if(!run)return [];
 const output=run.output||{},master=run.stage==='consolidation',items=master?(output.masterStories||[]):(output.epics||[]);
 const approved=Boolean(run.revision&&run.approval?.revision===run.revision);
 const receipts=(await pool.query(`SELECT count(DISTINCT receipt.local_id)::int AS confirmed FROM pm_proposal.receipts receipt
  JOIN pm_proposal.runs child ON child.id=receipt.run WHERE child.project=$1 AND child.parent=$2
  AND child.snapshot->>'parentRevision'=$3 AND receipt.state='confirmed' AND receipt.tracker_id IS NOT NULL`,[projectId,run.id,run.revision])).rows[0]?.confirmed||0;
 const state=run.state==='complete'?(approved?'completed':'waiting'):run.state==='running'?'active':run.state==='queued'?'queued':['failed','blocked','interrupted','reconciliation_required','replay_unavailable'].includes(run.state)?'needs_attention':'waiting';
 const progress=run.progress||{};
 const summary=run.state==='complete'?(master?items.length+' master stories grouped into '+(output.epics||[]).length+' Epics. '+(approved?'Plan approved. '+receipts+' saved publication receipts confirmed.':'Awaiting approval.'):(items.length+' proposed Epics. '+(approved?'Proposal approved.':'Awaiting approval.'))):String(progress.error||progress.message||progress.stage||'Planning '+run.state.replaceAll('_',' '))+(progress.total!=null?' · '+(progress.completed||0)+' of '+progress.total:'');
 const preview=[summary,...items.slice(0,30).map(item=>[item.title,item.outcome||item.purpose].filter(Boolean).join(' — ')),...(items.length>30?['Open the saved plan to review all '+items.length+' items.']:[]),'Review the current saved plan in Work Packages → Planning. Publication, grooming and implementation are separate steps.'].join('\n\n');
 const revision=(await pool.query('SELECT coalesce(max(revision),0)::text AS revision FROM pm_live.activities WHERE project_id=$1',[projectId])).rows[0]?.revision||'0';
 return [{project_id:projectId,activity_id:'planning:'+run.id,revision,title:master?'Master story plan':'Epic proposal',status:state,agent_id:'backlog',started_at:run.created_at,updated_at:progress.at||run.created_at,summary:safeText(summary),preview:safeText(preview,12000),content_kind:'text',metrics:{},authoritative:true,plan_id:run.id,plan_revision:run.revision}];
}
module.exports={current};

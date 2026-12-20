const {inventory}=require('./adoption.cjs');
const {projectTransaction}=require('./planning-modes.cjs');

const linkId=(row,key)=>Number(row._links?.[key]?.href?.match(/\/(\d+)\/?$/)?.[1])||null;
const rootEpics=(rows,epicType)=>rows.filter(row=>(epicType?linkId(row,'type')===epicType:String(row._links?.type?.title||'').trim().toLowerCase()==='epic')&&!row._links?.parent?.href);

function trackerOutcome(row){
  const raw=String(row.description?.raw??'');
  return (raw.match(/<!-- auto-pm-approved-scope -->\n([\s\S]*?)\n<!-- \/auto-pm-approved-scope -->/)?.[1]??raw)
    .replace(/^auto-pm-key:.*$/gm,'').trim();
}
async function syncEpics(pool,projectId,read,{dryRun=true}={}){
  if(typeof dryRun!=='boolean')throw Error('Specify a boolean dry-run mode');
  const {rows:[binding]}=await pool.query(
    'SELECT tracker_project_id,epoch FROM pm_planning.project_modes WHERE project_id=$1',[projectId]);
  const trackerProjectId=Number(binding?.tracker_project_id);
  if(!Number.isSafeInteger(trackerProjectId)||trackerProjectId<=0)throw Error('Confirm an OpenProject binding first');

  return projectTransaction(pool,async db=>{
    await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
    const {rows:[mode]}=await db.query(
      'SELECT tracker_project_id,epoch FROM pm_planning.project_modes WHERE project_id=$1',[projectId]);
    if(Number(mode?.tracker_project_id)!==trackerProjectId||String(mode.epoch)!==String(binding.epoch))
      throw Error('OpenProject binding changed during registry synchronization');
    const types=await require('./project-types.cjs').binding(db,projectId);
    const rows=await require('./feature-tracker-scope.cjs').filterInventory(db,projectId,await inventory(read,trackerProjectId));
    const epics=rootEpics(rows,types.epic);
    const {rows:registered}=await db.query(
      'SELECT tracker_wp_id,title,lock_version,present,outcome FROM pm_planning.epic_registry WHERE project_id=$1 AND tracker_project_id=$2',
      [projectId,trackerProjectId]);
    const known=new Map(registered.map(row=>[Number(row.tracker_wp_id),row]));
    const seen=new Set(epics.map(row=>row.id));
    const missing=registered.filter(row=>row.present&&!seen.has(Number(row.tracker_wp_id))).map(row=>Number(row.tracker_wp_id));
    const result={dryRun,trackerProjectId,count:epics.length,added:[],updated:[],missing};
    for(const row of epics){
      const previous=known.get(row.id);
      const outcome=trackerOutcome(row);
      if(previous&&row.lockVersion<Number(previous.lock_version))throw Error('OpenProject Epic revision went backwards');
      if(!previous)result.added.push(row.id);
      else if(!previous.present||previous.title!==row.subject||previous.outcome!==outcome||Number(previous.lock_version)!==row.lockVersion)
        result.updated.push(row.id);
      if(!dryRun)await db.query(`INSERT INTO pm_planning.epic_registry AS registry
        (project_id,tracker_project_id,tracker_wp_id,planning_epic_id,title,lock_version,outcome)
        VALUES ($1,$2,$3,(SELECT id FROM pm_planning.epics WHERE project_id=$1 AND tracker_project_id=$2 AND tracker_wp_id=$3),$4,$5,$6)
        ON CONFLICT (project_id,tracker_project_id,tracker_wp_id) DO UPDATE
        SET planning_epic_id=excluded.planning_epic_id,title=excluded.title,outcome=excluded.outcome,lock_version=excluded.lock_version,present=true
        WHERE (registry.planning_epic_id,registry.title,registry.outcome,registry.lock_version,registry.present)
        IS DISTINCT FROM (excluded.planning_epic_id,excluded.title,excluded.outcome,excluded.lock_version,true)`,
      [projectId,trackerProjectId,row.id,row.subject,row.lockVersion,outcome]);
    }
    if(!dryRun&&missing.length)await db.query(`UPDATE pm_planning.epic_registry SET present=false
      WHERE project_id=$1 AND tracker_project_id=$2 AND tracker_wp_id=ANY($3::bigint[])`,[projectId,trackerProjectId,missing]);
    return result;
  });
}

module.exports={syncEpics,rootEpics,linkId,trackerOutcome};

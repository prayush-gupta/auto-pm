async function canonicalEpic(db,projectId,id){
  const visited=new Set();
  for(;;){
    if(visited.has(id))throw Error('Circular Epic alias');
    visited.add(id);
    const {rows:[row]}=await db.query('SELECT survivor_epic_id FROM pm_planning.epic_merge_aliases WHERE project_id=$1 AND retired_epic_id=$2',[projectId,id]);
    if(!row)return id;
    id=row.survivor_epic_id;
  }
}
async function mergePreflight(db,project,tracker,survivor,duplicate,children){
  const {rows}=await db.query('SELECT id,tracker_wp_id,state FROM pm_planning.epics WHERE project_id=$1 AND tracker_project_id=$2 AND tracker_wp_id=ANY($3::bigint[])',[project,tracker,[survivor,duplicate]]);
  const old=rows.find(row=>Number(row.tracker_wp_id)===duplicate);
  const current=rows.find(row=>Number(row.tracker_wp_id)===survivor);
  const {rows:stories}=await db.query("SELECT id,epic_id,story_key,tracker_wp_id,state FROM pm_planning.stories WHERE project_id=$1 AND (tracker_wp_id=ANY($2::bigint[]) OR epic_id=$3)",[project,children,old?.id??null]);
  if(!old&&!stories.length)return null;
  if(!old||!current||old.state!=='active'||current.state!=='active'||await canonicalEpic(db,project,current.id)!==current.id||
    await canonicalEpic(db,project,old.id)!==old.id||stories.some(row=>row.epic_id!==old.id||row.state!=='created'||!children.includes(Number(row.tracker_wp_id))))
    throw Error('Managed merge needs active bindings and settled tracked stories.');
  const pending=await db.query("SELECT 1 FROM pm_planning.write_intents WHERE project_id=$1 AND epic_id=ANY($2::uuid[]) AND state NOT IN ('confirmed','failed','abandoned') LIMIT 1",
    [project,[old.id,current.id]]);
  if(pending.rowCount)throw Error('Settle outstanding Epic and story deliveries before merging.');
  const {rows:ownership}=await db.query(`SELECT o.requirement_key FROM pm_planning.epic_structure_owners o
    JOIN pm_planning.epic_structure_bindings b ON b.project_id=o.project_id AND b.candidate_key=o.epic_key
    WHERE o.project_id=$1 AND b.epic_id=$2 ORDER BY o.requirement_key`,[project,old.id]);
  return {old:old.id,current:current.id,stories,requirementKeys:ownership.map(row=>row.requirement_key)};
}
async function recordMerge(db,project,revision,merge){
  if(!merge)return;
  await db.query(`INSERT INTO pm_planning.epic_merge_aliases(project_id,retired_epic_id,survivor_epic_id,cleanup_revision,transferred)
    VALUES ($1,$2,$3,$4,$5)`,[project,merge.old,merge.current,revision,{stories:merge.stories,requirementKeys:merge.requirementKeys}]);
  await db.query(`UPDATE pm_planning.epic_structure_owners o SET epic_key=target.candidate_key
    FROM pm_planning.epic_structure_bindings source,pm_planning.epic_structure_bindings target
    WHERE o.project_id=$1 AND source.project_id=o.project_id AND target.project_id=o.project_id
      AND source.epic_id=$2 AND target.epic_id=$3 AND o.epic_key=source.candidate_key`,[project,merge.old,merge.current]);
  await db.query("UPDATE pm_planning.epics SET state='rejected' WHERE project_id=$1 AND id=$2",[project,merge.old]);
  await db.query('UPDATE pm_planning.epic_structure SET needs_review=true WHERE project_id=$1',[project]);
  await db.query("UPDATE pm_planning.story_plans SET needs_review=true WHERE project_id=$1 AND epic_id=$2 AND status<>'superseded'",[project,merge.current]);
}
async function mergeHistory(db,project,id){
  const canonical=await canonicalEpic(db,project,id);
  const {rows}=await db.query(`SELECT a.*, e.epic_key, (SELECT jsonb_agg(p.id ORDER BY p.version)
      FROM pm_planning.story_plans p WHERE p.project_id=a.project_id AND p.epic_id=a.retired_epic_id) AS historical_plan_ids
    FROM pm_planning.epic_merge_aliases a JOIN pm_planning.epics e ON e.project_id=a.project_id AND e.id=a.retired_epic_id
    WHERE a.project_id=$1`,[project]);
  const aliases=[];
  for(const row of rows)if(await canonicalEpic(db,project,row.retired_epic_id)===canonical)aliases.push(row);
  const {rows:historicalPlans}=await db.query(`SELECT p.* FROM pm_planning.story_plans p
    WHERE p.project_id=$1 AND p.epic_id=ANY($2::uuid[]) ORDER BY p.epic_id,p.version`,[project,aliases.map(row=>row.retired_epic_id)]);
  return {requested:id,canonical,aliases,historicalPlans};
}
module.exports={canonicalEpic,mergePreflight,recordMerge,mergeHistory};

'use strict';

// Tracker projects are shared by sibling Features. Package membership, never
// destination alone, selects a delivery owner. Call after normal access checks.
const positive=value=>Number.isSafeInteger(Number(value))&&Number(value)>0;
async function hierarchyInstalled(db){
 const row=(await db.query("SELECT to_regclass('pm_workspace.projects') IS NOT NULL AS hierarchy_installed")).rows[0];
 return row?.hierarchy_installed===true;
}
async function parentBinding(db,featureId){
 if(!await hierarchyInstalled(db))return null;
 const row=(await db.query(`SELECT f.id AS "featureId",f.binding_revision::text AS "bindingRevision",f.parent_project_id AS "projectId",f.workspace_id AS "workspaceId",
  pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,c.tracker_project_id) AS "trackerProjectId",c.archived_at AS "parentArchivedAt",
  coalesce(f.content->'archived'='true'::jsonb,false) AS archived
  FROM pm_workspace.features f LEFT JOIN pm_workspace.projects c ON c.id=f.parent_project_id
  WHERE f.id=$1`,[featureId])).rows[0];
 if(!row?.projectId)return null;
 if(!positive(row.trackerProjectId))throw Error('Set a default destination in Project Settings or an override in Feature Settings.');
 if(row.archived||row.parentArchivedAt)throw Error('Feature or parent Project is archived.');
 return {...row,trackerProjectId:Number(row.trackerProjectId)};
}
async function membershipRows(db,featureIds){
 if(!featureIds.length)return [];
 const installed=(await db.query(`SELECT to_regclass('pm_planning.stories') IS NOT NULL AS stories,
  to_regclass('pm_planning.epics') IS NOT NULL AS epics,
  to_regclass('pm_proposal.receipts') IS NOT NULL AND to_regclass('pm_proposal.runs') IS NOT NULL AS proposals`)).rows[0]||{};
 const clauses=[`SELECT project AS feature_id,wp_id AS work_package_id FROM pm_workspace.package_links WHERE project=ANY($1::uuid[])`,
  `SELECT p.id AS feature_id,(item.value->>'id')::bigint AS work_package_id FROM pm_workspace.features p
   CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(p.content->'items')='object' THEN p.content->'items' ELSE '{}'::jsonb END) item
   WHERE p.id=ANY($1::uuid[]) AND item.value->>'id' ~ '^[0-9]{1,15}$'`];
 if(installed.stories)clauses.push(`SELECT project_id AS feature_id,tracker_wp_id AS work_package_id FROM pm_planning.stories WHERE project_id=ANY($1::uuid[]) AND tracker_wp_id IS NOT NULL`);
 if(installed.epics)clauses.push(`SELECT project_id AS feature_id,tracker_wp_id AS work_package_id FROM pm_planning.epics WHERE project_id=ANY($1::uuid[]) AND tracker_wp_id IS NOT NULL`);
 if(installed.proposals)clauses.push(`SELECT r.project AS feature_id,p.tracker_id AS work_package_id FROM pm_proposal.receipts p JOIN pm_proposal.runs r ON r.id=p.run WHERE r.project=ANY($1::uuid[]) AND p.state='confirmed' AND p.tracker_id IS NOT NULL`);
 return (await db.query(clauses.join('\nUNION\n'),[featureIds])).rows;
}
async function ownedIds(db,featureId){
 return [...new Set((await membershipRows(db,[featureId])).map(row=>Number(row.work_package_id)).filter(positive))];
}
async function filterInventory(db,featureId,rows){
 const binding=await parentBinding(db,featureId);
 if(!binding)return rows;
 const owned=new Set(await ownedIds(db,featureId));
 return rows.filter(row=>owned.has(Number(row.id)));
}
async function resolveOwner(db,trackerProjectId,workPackageId){
 if(!positive(trackerProjectId)||!positive(workPackageId))throw Error('Tracker and work package identity required.');
 const hierarchy=await hierarchyInstalled(db);
 const rows=(await db.query(hierarchy?`SELECT f.id,f.name,f.content,f.binding_revision::text AS "bindingRevision",f.parent_project_id,f.parent_project_id AS "projectId",f.workspace_id AS "workspaceId"
  FROM pm_workspace.features f LEFT JOIN pm_workspace.projects c ON c.id=f.parent_project_id
  LEFT JOIN pm_planning.project_modes m ON m.project_id=f.id
  WHERE (CASE WHEN f.parent_project_id IS NOT NULL THEN pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,c.tracker_project_id) ELSE
    coalesce(m.tracker_project_id,nullif(f.content#>>'{openProject,id}','')::bigint,nullif(f.content#>>'{settings,openProjectId}','')::bigint) END)=$1
   AND c.archived_at IS NULL AND coalesce(f.content->'archived'='true'::jsonb,false)=false`:
  `SELECT f.id,f.name,f.content FROM pm_workspace.features f JOIN pm_planning.project_modes m ON m.project_id=f.id WHERE m.tracker_project_id=$1`,[Number(trackerProjectId)])).rows;
 const memberships=await membershipRows(db,rows.map(row=>row.id));
 const owners=new Set(memberships.filter(row=>Number(row.work_package_id)===Number(workPackageId)).map(row=>row.feature_id));
 if(owners.size>1)throw Error('Work package has ambiguous Feature ownership.');
 return rows.find(row=>owners.has(row.id))||null;
}
async function assertOwned(db,featureId,workPackageId){
 const binding=await parentBinding(db,featureId);
 if(!binding)return; // Existing non-hierarchy paths retain their explicit checks.
 const owner=await resolveOwner(db,binding.trackerProjectId,workPackageId);
 if(owner?.id!==featureId)throw Error('Work package belongs to another Feature or has no verified membership.');
}
async function recordPackage(db,featureId,workPackageId){
 if(!positive(workPackageId))throw Error('Verified work package ID required.');
 await db.query('INSERT INTO pm_workspace.package_links(wp_id,project) VALUES($1,$2) ON CONFLICT(wp_id) DO NOTHING',[Number(workPackageId),featureId]);
 const owner=(await db.query('SELECT project FROM pm_workspace.package_links WHERE wp_id=$1',[Number(workPackageId)])).rows[0];
 if(owner?.project!==featureId)throw Error('Work package already belongs to another Feature.');
}
// Pending intents keep correlation inside the request. Runner receipts flatten it.
function matchesRecordedBinding(record,featureId,binding,repositoryId){
 return [record,record?.job?.correlation].every(pin=>!pin||(
  (pin.feature_id==null||pin.feature_id===featureId)&&
  (pin.binding_revision==null||String(pin.binding_revision)===binding.bindingRevision)&&
  (pin.tracker_project_id==null||Number(pin.tracker_project_id)===binding.trackerProjectId)&&
  (pin.repository_id==null||pin.repository_id===repositoryId)
 ));
}
module.exports={parentBinding,membershipRows,ownedIds,filterInventory,resolveOwner,assertOwned,recordPackage,matchesRecordedBinding};

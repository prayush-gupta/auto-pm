const {inventory,previewAdoption}=require('./adoption.cjs');
const {transaction,lockProjectMode}=require('./planning-modes.cjs');

const positive=id=>Number.isSafeInteger(id)&&id>0;
function destination(content){
  const hints=[content.openProject?.id,content.settings?.openProjectId]
    .filter(value=>value!==null&&value!==undefined&&value!=='').map(Number);
  if(hints.some(id=>!positive(id))||new Set(hints).size>1)throw Error('OpenProject destination is inconsistent');
  if(hints.length)return hints[0];
  // Legacy publications without an explicit link belong to the original tracker project.
  return null;
}

const tracker=scope=>require('./project-tracker.cjs').client({...scope,missingAsNull:true});
const readTracker=require('./project-tracker.cjs').reader;


async function verifyDestination(call,id){
  const row=await call('GET','/api/v3/projects/'+id);
  if(!row||!positive(row.id)||row.active!==true||typeof row.identifier!=='string')throw Error('Select a verified active OpenProject project');
  if(typeof id==='number'&&row.id!==id)throw Error('OpenProject project identity changed');
  return {id:row.id,identifier:row.identifier,name:row.name};
}

async function setup(pool,projectId,{action,trackerProjectId,actor},call=tracker({featureId:projectId}),read=readTracker({featureId:projectId}),registerStatusMap=(id,options)=>require('./project-status-maps.cjs').ensure(id,options)){
  if(!['create','link','enable-empty'].includes(action))throw Error('Choose a planning setup action');
  if(action==='link'&&!positive(trackerProjectId))throw Error('Select a valid OpenProject project ID');
  const db=await pool.connect();
  try{return await transaction(db,async()=>{
    // Serialize setup and destination ownership across Workspace projects, including old rows without a mode.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('autopm.planning.destination'))");
    const mode=await lockProjectMode(db,projectId);
    const {rows:[project]}=await db.query('SELECT name,content FROM pm_workspace.features WHERE id=$1',[projectId]);
    const parent=await require('./feature-tracker-scope.cjs').parentBinding(db,projectId);
    const current=destination(project.content);
    if(mode.tracker_project_id&&current&&Number(mode.tracker_project_id)!==current)
      throw Error('The saved planning destination conflicts with the existing project link');
    if(parent&&[current,Number(mode.tracker_project_id)||null].some(value=>value&&value!==parent.trackerProjectId))
      throw Error('Saved planning destination conflicts with the current feature destination');
    const fixed=parent?.trackerProjectId||current||Number(mode.tracker_project_id)||null;
    if(fixed&&action==='link'&&trackerProjectId!==fixed)throw Error('Preserve the existing OpenProject link');
    if(action==='enable-empty'&&!fixed)throw Error('Set up an OpenProject destination first');
    // Creation must ignore the existing-project input left in the setup form.
    let id=fixed||(action==='link'?trackerProjectId:null);
    if(!id&&action==='create'){
      // Resetting the binding advances its durable mode epoch. Recover lost
      // responses within that generation, without rediscovering retired projects.
      const epoch=String(mode.epoch||'1');
      const identifier='autopm-'+projectId.replaceAll('-','')+(epoch==='1'?'':'-binding-'+epoch);
      let row=await call('GET','/api/v3/projects/'+identifier);
      if(!row)row=await call('POST','/api/v3/projects',{name:project.name,identifier,public:false});
      if(row.identifier!==identifier||row.public!==false||!positive(row.id))
        throw Error('OpenProject did not verify the dedicated project identity');
      id=row.id;
    }
    const verified=await verifyDestination(call,id);
    const {rows:others}=await db.query('SELECT id,content,parent_project_id FROM pm_workspace.features WHERE id<>$1',[projectId]);
    if(others.some(row=>{
      if(parent&&row.parent_project_id===parent.projectId)return false;
      try{return destination(row.content)===verified.id;}catch{
        return [row.content.openProject?.id,row.content.settings?.openProjectId].some(value=>Number(value)===verified.id);
      }
    }))throw Error('This OpenProject destination is already linked to another Workspace project');
    const items=await require('./feature-tracker-scope.cjs').filterInventory(db,projectId,await inventory(read,verified.id));
    if(action==='enable-empty'&&(items.length||mode.draining))throw Error('Review the adoption preview before enabling Incremental planning');
    verified.types=await require('./project-types.cjs').ensureConfigured(call,verified.id,{preferredMilestoneId:project.content.openProject?.types?.milestone});
    verified.statusMap=await registerStatusMap(verified.id,{call,preferred:project.content.openProject?.statusMap});
    if(JSON.stringify(project.content.openProject)!==JSON.stringify(verified))
      await db.query(`UPDATE pm_workspace.features SET content=jsonb_set(content,'{openProject}',$2::jsonb),
        version=version+1,updated_at=now() WHERE id=$1`,[projectId,verified]);
    if(!mode.tracker_project_id)
      await db.query(`UPDATE pm_planning.project_modes SET tracker_project_id=$2,tracker_instance='local-openproject'
        WHERE project_id=$1`,[projectId,verified.id]);
    if(action==='enable-empty'&&mode.mode!=='incremental'){
      await db.query(`UPDATE pm_planning.project_modes SET mode='incremental',epoch=epoch+1,changed_at=now(),changed_by=$2
        WHERE project_id=$1`,[projectId,actor]);
      await db.query("INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,'Enabled incremental planning',$3)",
        [projectId,actor,{trackerProjectId:id,inventoryCount:0}]);
    }
    if(project.content.bootstrap?.runId){
      const current=(await db.query('SELECT * FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];
      await require('./bootstrap/repository.cjs').ensure(db,current);
    }
    return {destination:verified,inventoryCount:items.length,mode:action==='enable-empty'?'incremental':mode.mode};
  });}finally{db.release();}
}

async function scope(pool,projectId,{incremental=false}={}){
  if(typeof projectId!=='string'||!/^[a-f0-9-]{36}$/.test(projectId))return null;
  const {rows:[row]}=await pool.query(`SELECT p.content,m.tracker_project_id,m.mode
    FROM pm_workspace.features p LEFT JOIN pm_planning.project_modes m ON m.project_id=p.id WHERE p.id=$1`,[projectId]);
  const parent=await require('./feature-tracker-scope.cjs').parentBinding(pool,projectId);
  if(!row||!row.tracker_project_id||(incremental&&row.mode!=='incremental')||
    (parent&&parent.trackerProjectId!==Number(row.tracker_project_id))||
    destination(row.content)!==Number(row.tracker_project_id))return null;
  return {projectId,featureId:projectId,parentProjectId:parent?.projectId??null,trackerProjectId:Number(row.tracker_project_id),mode:row.mode};
}

module.exports={setup,scope,destination,tracker,readTracker,previewAdoption};

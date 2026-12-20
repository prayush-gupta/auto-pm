'use strict';
const connector=require('./tracker-destinations.cjs');
function fail(status,message){throw Object.assign(Error(message),{status});}
const numeric=value=>value==null?null:Number(value);
async function conflict(db,projectId,destinationId){
 return (await db.query('SELECT pm_workspace.destination_conflict($1,$2) AS owned',[projectId,destinationId])).rows[0].owned;
}
async function search(db,owner,body,transport=connector){
 const result=await transport.search(body);
 for(const item of result.items)if(await conflict(db,owner,item.id))item.status='owned';
 return result;
}
async function describeFeatures(features,transport=connector,trackerFor){
 const names=new Map();
 for(const f of features){
  const id=numeric(f.trackerProjectId);
  // The same numeric destination may resolve differently with another binding.
  const key=trackerFor?f.featureId+':'+id:id;
  if(id&&!names.has(key)){
   const client=trackerFor?trackerFor(f.featureId):transport;
   names.set(key,(await client.validate(id)).name||'Connection unavailable');
  }
  f.trackerDestination=names.get(key)??null;
 }
 return features;
}
// The caller holds the IAM administration lock and locks the parent on POST.
// The database rechecks dependency and ownership invariants at mutation time.
async function handle({db,project,featureId,method,body,actor,audit,authorized,visible,canManage=authorized,transport=connector}){
 const {projectId}=project;
 if(!['GET','POST'].includes(method))fail(405,'Unsupported method.');
 const write=method==='POST';
 const features=(await db.query(`SELECT f.id,f.name,f.binding_mode AS mode,f.binding_revision AS revision,
  f.tracker_override_id AS custom,pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,c.tracker_project_id) AS effective,
  coalesce(f.content->'archived'='true'::jsonb,false) AS archived
  FROM pm_workspace.features f JOIN pm_workspace.projects c ON c.id=f.parent_project_id
  WHERE c.id=$1 ORDER BY f.id${write?' FOR UPDATE OF f':''}`,[projectId])).rows;
 const feature=features.find(f=>f.id===featureId);
 if(featureId?(!feature||!visible(featureId)):!canManage&&!features.some(f=>visible(f.id)))fail(404,'Project or Feature unavailable.');
 const canEdit=authorized&&!project.archivedAt&&!feature?.archived;
 if(write&&!authorized)fail(403,'OpenProject binding administration denied.');
 if(write&&!canEdit)fail(409,'Restore the archived Project or Feature first.');
 if(write&&body?.action==='search'){
  return search(db,projectId,body,transport);
 }
 const inherited=features.filter(f=>f.mode==='inherit');
 const current=numeric(project.trackerProjectId);
 const revision=Number(feature?.revision??project.bindingRevision);
 if(write&&body?.action==='createAndBind'){
  if(body.revision!==revision||body.projectRevision!==Number(project.bindingRevision))
   fail(409,'The destination changed. Reload and review it before saving.');
  // Check reservations and published work before creating anything externally.
  const check=await handle({db,project,featureId,method:'GET',actor,audit,authorized,visible,canManage,transport});
  if(check.changeBlockers.length)fail(409,check.changeBlockers.join(' '));
  // The connector scopes this key to the Project and Feature. Reuse it across
  // reloads and transaction rollbacks until this binding revision changes.
  const requestKey=require('node:crypto').createHash('sha256').update('binding:'+revision).digest('hex')
   .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/,'$1-$2-$3-$4-$5');
  const created=await transport.create({name:body.name,projectId,featureId,requestKey});
  await audit({status:'created',externalId:created.id});
  body={...body,action:'save',mode:feature?'override':'default',destinationId:created.id};
 }
 let mode=feature?.mode??'default',custom=numeric(feature?.custom),parent=current;
 const changeBlockers=[];
 if(write){
  if(!['impact','save'].includes(body?.action)||!(feature?['inherit','override']:['default']).includes(body.mode))
   fail(400,'Choose a binding mode.');
  if(body.revision!==revision||(feature&&body.mode==='inherit'&&body.projectRevision!==Number(project.bindingRevision)))fail(409,'The destination changed. Reload and review it before saving.');
  const id=body.destinationId;
  mode=body.mode;
  if(!(Number.isSafeInteger(id)&&id>0&&mode!=='inherit'||id===null&&mode!=='override'))fail(400,'Select a destination or use the Project default.');
  if(feature)custom=id;
  else parent=id;
 }
 const target=feature?numeric((await db.query('SELECT pm_workspace.effective_tracker($1,$2,$3) AS id',[mode,custom,parent])).rows[0].id):parent;
 const cache=new Map();
 async function destination(id){
  if(id===null)return null;
  if(!cache.has(id))cache.set(id,await conflict(db,projectId,id)?{id,status:'owned',name:null}:await transport.validate(id));
  return cache.get(id);
 }
 const effective=await destination(target);
 const status=effective?.status??'unconfigured';
 if(write&&effective&&status!=='configured')changeBlockers.push(status==='owned'?'Another Auto-PM Project owns this destination. Choose a different project.':
  'OpenProject destination is '+status+'. Check access and select an active project.');
 if(canEdit){
  // Project publication takes FOR SHARE on the same parent locked by the
  // hierarchy POST. A committed reservation survives a lost tracker reply.
  if(!feature&&(!write||target!==current)){
   const {rows:[foundation]}=await db.query(`SELECT EXISTS (
    SELECT FROM jsonb_array_elements(state->'work') AS w
    WHERE w->>'publication' IS NOT NULL
   ) AS reserved FROM pm_workspace.project_foundations WHERE project_id=$1`,[projectId]);
   if(!foundation)changeBlockers.push('Project Foundation state is unavailable. Check migration status before changing the default.');
   else if(foundation.reserved)changeBlockers.push('Keep the Project default for reserved or published Foundation Tasks. Reconcile their tracker receipts first.');
  }
  for(const f of feature?[feature]:inherited){
   if(write&&numeric(f.effective)===target)continue;
   const {rows:[{reasons}]}=await db.query('SELECT pm_workspace.binding_blockers($1) AS reasons',[f.id]);
   for(const reason of reasons)changeBlockers.push(f.name+' ('+f.id+'): '+reason);
  }
 }
 if(write&&body.action==='save'){
  if(changeBlockers.length)fail(409,changeBlockers.join(' '));
  if(feature)await db.query('UPDATE pm_workspace.features SET binding_mode=$2,tracker_override_id=$3 WHERE id=$1',[featureId,mode,custom]);
  else await db.query('UPDATE pm_workspace.projects SET tracker_project_id=$2,updated_by=$3,updated_at=now() WHERE id=$1',[projectId,parent,actor]);
  await audit({from:feature?numeric(feature.effective):current,to:target,status:mode,version:revision});
  const updated=(await db.query('SELECT binding_revision AS revision FROM pm_workspace.projects WHERE id=$1',[projectId])).rows[0];
  return handle({db,project:{...project,bindingRevision:updated.revision,trackerProjectId:parent},featureId,method:'GET',actor,audit,authorized,visible,
   transport:{validate:id=>destination(id)}});
 }
 return {projectId,featureId,mode,revision,projectRevision:Number(project.bindingRevision),projectDefault:await destination(parent),override:await destination(custom),
  effective,source:mode==='override'?'feature':'project',status,canEdit,changeBlockers,
  inheriting:canManage?inherited.length:undefined,overriding:canManage?features.length-inherited.length:undefined};
}
module.exports={handle,describeFeatures,search};

'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {authorized,transaction,snapshot} = require('./iam/transaction.cjs');
const {evaluate} = require('./iam/policy.cjs');
const {uuid}=require('./intelligence/contracts.cjs');
const {create:createIntake,records,storage}=require('./source-intake.cjs');

function create({pool,refreshProvider,integrations,bridge}) {
 async function projectAccess(context,id,operation,fn) {
  return transaction(pool,async db=>{
   await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
   const state=await snapshot(db,context.actorId,context.sessionId);
   state.session=await refreshProvider(db,state.session,context);
   const {rows:[project]}=await db.query(`SELECT id,name,workspace_id,guidance FROM pm_workspace.projects
    WHERE id=$1 AND archived_at IS NULL`,[id]);
   if(!project)throw Object.assign(Error('Project access denied'),{code:'IAM_DENIED'});
   const scope={workspaceId:project.workspace_id,projectId:project.id};
   const canEdit=evaluate(state,{operation:'projects.create',scope:{workspaceId:scope.workspaceId}}).allowed;
   let canRead=canEdit||evaluate(state,{operation:'content.view',scope}).allowed;
   if(!canRead&&operation==='content.view'){
    const {rows}=await db.query(`SELECT id FROM pm_workspace.features WHERE parent_project_id=$1 AND workspace_id=$2
     AND content->'archived' IS DISTINCT FROM 'true'::jsonb`,[id,scope.workspaceId]);
    canRead=rows.some(f=>evaluate(state,{operation:'content.view',scope:{...scope,projectId:f.id}}).allowed);
   }
   if(operation==='content.view'?!canRead:!canEdit)throw Object.assign(Error('Project access denied'),{code:'IAM_DENIED'});
   return fn(db,{...project,isProject:true,canEdit});
  });
 }
 return async function sourceHttp({req,res,route,body,url,reply,context,service,loadProject}) {
  let id = req.method === 'GET' ? url.searchParams.get('projectId') : body.projectId;
  uuid(id);
  let explicitProject=(req.method==='GET'?url.searchParams.get('scope'):body.scope)==='project';
  if(req.method==='GET'&&route==='source-open'&&!explicitProject){
   // A saved citation may predate ownership migration and still name its old
   // storage partition. Resolve the owner before applying current access.
   const sourceId=uuid(url.searchParams.get('sourceId'));
   const {rows:[moved]}=await pool.query(`SELECT source_project_id FROM pm_planning.operations
    WHERE id=$1 AND kind='source_intake' AND source_project_id IS NOT NULL AND result_ref->>'storageId'=$2`,[sourceId,id]);
   if(moved){id=moved.source_project_id;explicitProject=true;}
  }
  const project=explicitProject?await projectAccess(context,id,'content.view',(_,row)=>row):(await service.scope(context,[id]))[0];
  if (!project) return reply(403,{error:'Project access denied'});
  const projectScope = {projectId:project.id,workspaceId:project.workspace_id};
  project.intakeRun = explicitProject?(operation,fn)=>projectAccess(context,id,operation,fn):(operation,fn)=>authorized(pool,context,
   {operation,scope:projectScope,interfaceAction:true},async db=>{
    await db.query('SET LOCAL ROLE iam_worker');
    return fn(db);
   },{refreshProvider});
  const authorize = async (action,scope,db)=>{
   if(scope.featureId!==project.id||scope.workspaceId!==project.workspace_id||!['read','publish'].includes(action))return false;
   const operation = action==='publish' ? 'artifacts.publish' : 'content.view';
   if (!db) {
    await project.intakeRun(operation,async()=>{});
    return true;
   }
   return transaction({connect:async()=>({query:db.query.bind(db),release(){}})},async client=>{
    const state=await snapshot(client,context.actorId,context.sessionId);
    state.session=await refreshProvider(client,state.session,context);
    return evaluate(state,{operation,scope:projectScope,interfaceAction:true}).allowed;
   });
  };
  const connections = async () => !integrations || !project.parent_project_id ? [] :
   (await integrations.list({featureId:project.id},authorize)).connections;
  const intake = createIntake({
   folder:service.folder,bridge,connections,
   perform:(_,id,operation,input,options)=>integrations.perform({featureId:project.id},id,operation,input,{...options,authorize})
  });
  if (route==='source-list' && req.method==='GET') {
   const full=explicitProject?{sourceLinks:project.guidance?.links}:await loadProject(context,project);
   const bindings=require('./source-bindings.cjs').bindings(project.id).filter(([,b])=>!explicitProject||b.kind==='files').map(([id,b])=>({id,kind:b.kind,label:b.label||id}));
   const inherited=project.parent_project_id?await project.intakeRun('content.view',db=>records(db,project.parent_project_id)):[];
   return reply(200,{sources:[...await intake.list(project),...inherited],canEdit:!explicitProject||project.canEdit,
    parentProjectId:project.parent_project_id,links:full.sourceLinks||[],bindings,
    connections:(await connections()).filter(c=>/^(docs|design)\./.test(c.providerId)&&c.status==='verified')
     .map(({connectionId,providerId,label})=>({connectionId,providerId,label}))});
  }
  if (route==='source-open' && req.method==='GET') {
   const source=await intake.get(project,url.searchParams.get('sourceId'));
   if (!source.original) return reply(422,{error:'This reference has no retained original.'});
   const hash=url.searchParams.get('revision');
   if(hash&&!/^[a-f0-9]{64}$/.test(hash))return reply(400,{error:'Invalid retained source revision.'});
   const filename=hash?source.id+'-'+hash+path.extname(source.original):source.original;
   let file;
   try{file=await fs.readFile(path.join(await service.folder(storage(project,source)),'source-originals',filename));}
   catch(e){if(e.code==='ENOENT')return reply(404,{error:'Retained revision unavailable.'});throw e;}
   await intake.get(project,source.id);
   res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(source.name).replace(/'/g,'%27')});
   return res.end(file);
  }
  const action={
   'source-add':async()=>{
    if(!body.investigation)return intake.add(project,body);
    uuid(body.featureId);
    const [origin]=await service.scope(context,[body.featureId]);
    if(!origin||origin.id!==body.featureId||origin.workspace_id!==project.workspace_id||
       (explicitProject?origin.parent_project_id:origin.id)!==project.id)return reply(403,{error:'Invalid research scope.'});
    const feature=await loadProject(context,origin);
    const upload=require('./research-report.cjs').approvedUpload({...feature,parent_project_id:origin.parent_project_id},project,body);
    return intake.add(project,upload);
   },
   'source-repository':()=>intake.repository(project,body,async(db,input)=>{
    const {rows:[bound]}=await db.query(`SELECT f.content->'settings' AS settings
     FROM pm_workspace.features f JOIN pm_workspace.project_repositories r
     ON r.project=f.parent_project_id AND r.repository_id=f.content#>>'{settings,repositoryId}'
     WHERE f.id=$1 AND f.workspace_id=$2`,[project.id,project.workspace_id]);
    const repositoryId=bound?.settings?.repositoryId,branch=bound?.settings?.baseBranch||'main';
    if(!repositoryId||typeof input.bindingId!=='string')throw Object.assign(Error('Configure the Project repository and its local Git binding first.'),{status:422});
    return {repositoryId,branch};
   }),
   'source-retire':()=>intake.retire(project,body.sourceId),
   'source-refresh':()=>intake.refresh(project,body),
   'source-preview':()=>intake.migration(project,body),
   'source-migrate':()=>intake.migration(project,body,true)
  }[route];
  if(req.method==='POST'&&explicitProject&&['source-repository','source-preview','source-migrate'].includes(route))
   return reply(422,{error:'Use a verified Feature connection for repository continuation or publication.'});
  if(req.method==='POST'&&!explicitProject&&body.shared===true)
   return reply(422,{error:'Add shared material from the Project source panel.'});
  if (req.method==='POST' && action) return reply(200,await action());
  return reply(405,{error:'Unsupported source action'});
 };
}

module.exports = {create};

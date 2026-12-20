'use strict';
const fs=require('node:fs'),path=require('node:path');
function bridge(route,body){const key=process.env.AUTO_PM_INSTALLATION_SETUP==='1'?process.env.AUTO_PM_RAG_KEY:process.env.WORKSPACE_BRIDGE_KEY||process.env.AUTO_PM_RAG_KEY;if(!key)throw Error('RAG backend credential unavailable');return fetch((process.env.RAG_INDEXER_URL||'http://host.docker.internal:8790')+route,{method:'POST',headers:{'Content-Type':'application/json','X-AutoPM-Key':key},body:JSON.stringify(body),signal:require("./timeout-policy.cjs").signal("workspace.folder-rag-http.request.1",1800000)}).then(async r=>{const data=await r.json();if(!r.ok)throw Error('Scoped Auto-RAG operation unavailable');return data;});}
function create({pool,projects,authorize,admin,resolveContext,origin,loadProject=async(context,p)=>(await pool.query('SELECT id,name,content,state,updated_at FROM pm_workspace.features WHERE id=$1',[p.id])).rows[0],background=true,sourceHttp,intakeSources}){
 const service=require('./folder-rag.cjs').createService({pool,projects,authorize,admin,bridge,intakeSources,rebuildAllowed:background,bindings:()=>{const file=process.env.AUTO_PM_FOLDER_RAG_BINDINGS_FILE;return file?JSON.parse(fs.readFileSync(file,'utf8')):{};}});
 async function http(req,res,provided){const expectedOrigin=typeof origin==='function'?origin(req):origin;const url=new URL(req.url,expectedOrigin||'http://localhost');if(!url.pathname.startsWith('/api/folder-rag/'))return false;
  const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  try{const context=provided||await resolveContext(req);if(!context){reply(401,{error:'Sign in required'});return true;}let body={};if(req.method==='POST'){const expected=typeof origin==='function'?origin(req):origin;if(req.headers.origin!==expected||req.headers['content-type']?.split(';')[0]!=='application/json'){reply(403,{error:'Same-origin JSON required'});return true;}let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>(/\/(upload|source-add)$/.test(url.pathname)?8_000_000:65536))throw Error('Request too large');}body=JSON.parse(raw||'{}');}
   const route=url.pathname.slice('/api/folder-rag/'.length);
   if(route.startsWith('source-')&&sourceHttp){await sourceHttp({req,res,route,body,url,reply,context,service,loadProject});return true;}
   if(route==='upload'&&req.method==='POST'){const p=(await service.scope(context,[body.projectId]))[0];if(!p){reply(403,{error:'Project access denied'});return true;}await authorize(context,p,'documents.edit');reply(201,await service.upload(p,body));return true;}
   if(route==='history'&&req.method==='GET'){reply(200,await service.history(context,url.searchParams.get('conversationId')));return true;}
   if(route==='projects'&&req.method==='GET'){reply(200,{projects:await service.scope(context)});return true;}
   if(route==='settings'){if(!['GET','POST'].includes(req.method)){reply(405,{});return true;}reply(200,await service.settings(context,req.method==='POST'?body:undefined));return true;}
   if(route==='health'&&req.method==='GET'){await admin(context);const r=await fetch((process.env.RAG_INDEXER_URL||'http://host.docker.internal:8790')+'/health',{signal:require("./timeout-policy.cjs").signal("workspace.folder-rag-http.request.2",5000)});reply(200,{reachable:r.ok,...await r.json()});return true;}
   if(['status','refresh'].includes(route)){const id=route==='status'?url.searchParams.get('projectId'):body.projectId;const project=(await service.scope(context,[id]))[0];if(!project){reply(403,{error:'Project access denied'});return true;}if(route==='status'&&req.method==='GET'){reply(200,await service.status(project));return true;}if(route==='refresh'&&req.method==='POST'){await authorize(context,project,'content.view');const full=await loadProject(context,project);reply(202,await service.refresh(full));return true;}}
   if(['search','ask'].includes(route)&&req.method==='POST'){reply(200,await service.query(context,body,route==='ask'));return true;}
   reply(404,{error:'Unknown RAG operation'});
  }catch(e){reply(e.code==='IAM_DENIED'||e.code==='ACCESS_DENIED'?403:e.status||503,{error:e.code==='IAM_DENIED'?'Project access denied':e.message});}return true;
 }
 if(background)service.start();return {service,http};
}
function legacy(pool,origin){const access=require('./access.cjs').access;
 // Legacy IAM has only platform roles. Administrators already manage every
 // project. Members get no RAG scope until project IAM can verify their grants.
 const admin=async context=>{if(!context.admin)throw Object.assign(Error('Managed project access is required for non-administrators'),{code:'IAM_DENIED'});};
 return create({pool,origin,resolveContext:async req=>{const a=await access(pool,req);return a.allowed?{...a,actorId:a.login}:null;},admin,authorize:admin,projects:async context=>{if(!context.admin)return [];return (await pool.query('SELECT id,name,state FROM pm_workspace.features')).rows;}});
}
function managed({pool,refreshProvider,origin,integrations}){const {authorized,transaction,snapshot}=require('./iam/transaction.cjs'),{evaluate,authentication}=require('./iam/policy.cjs');
 const authorize=(context,p,operation)=>authorized(pool,context,{operation,scope:p?{projectId:p.id,workspaceId:p.workspace_id}:undefined},async()=>{}, {refreshProvider});
 const loadProject=(context,p)=>authorized(pool,context,{operation:'content.view',scope:{projectId:p.id,workspaceId:p.workspace_id}},async db=>{
  const role=(await db.query('SELECT current_user AS name')).rows[0].name;
  const parent=(await db.query(`SELECT c.id,pm_workspace.effective_tracker(f.binding_mode,f.tracker_override_id,c.tracker_project_id) AS tracker_project_id,c.guidance FROM pm_workspace.features f
   JOIN pm_workspace.projects c ON c.id=f.parent_project_id WHERE f.id=$1 AND c.archived_at IS NULL`,[p.id])).rows[0];
  try{
   await db.query('SET LOCAL ROLE iam_worker');
   const project=(await db.query('SELECT id,name,content,state,updated_at FROM pm_workspace.features WHERE id=$1',[p.id])).rows[0];
   if(!project)throw Object.assign(Error('Access denied'),{code:'IAM_DENIED'});
   project.ragEvents=(await db.query('SELECT id,at,actor,action,detail FROM pm_workspace.events WHERE project=$1 ORDER BY id',[p.id])).rows;
   if(parent){
    project.sourceLinks=parent.guidance?.links||[];
    const workPackageIds=await require('./feature-tracker-scope.cjs').ownedIds(db,p.id);
    project.trackerScope={trackerProjectId:parent.tracker_project_id,workPackageIds};
   }
   return project;
  }finally{await db.query('SET LOCAL ROLE "'+role.replaceAll('"','""')+'"');}
 },{refreshProvider});
 // A managed deployment must use its existing signed service authority for
 // unattended content reads. Never use a user's session as a cron credential.
 return create({pool,origin,background:false,loadProject,
 intakeSources:(context,p)=>authorized(pool,context,{operation:'content.view',scope:{projectId:p.id,workspaceId:p.workspace_id}},
  async db=>{await db.query('SET LOCAL ROLE iam_worker');return require('./source-context.cjs').visibleRecords(db,p.id,p.parent_project_id);},{refreshProvider}),
 sourceHttp:require("./source-intake-http.cjs").create({pool,refreshProvider,integrations,bridge}),admin:c=>authorize(c,null,'integrations.manage'),authorize,projects:context=>transaction(pool,async db=>{const s=await snapshot(db,context.actorId,context.sessionId);s.session=await refreshProvider(db,s.session,context);if(authentication(s,false))throw Object.assign(Error('Sign in required'),{code:'IAM_DENIED'});return (await db.query(`SELECT f.id,f.name,f.state,f.workspace_id,f.parent_project_id FROM pm_workspace.features f LEFT JOIN pm_workspace.projects p ON p.id=f.parent_project_id WHERE f.workspace_id IS NOT NULL AND p.archived_at IS NULL AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb`)).rows.filter(p=>evaluate(s,{operation:'content.view',scope:{projectId:p.id,workspaceId:p.workspace_id}}).allowed);})});
}
module.exports={create,legacy,managed,bridge};

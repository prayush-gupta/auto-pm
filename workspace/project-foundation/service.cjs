'use strict';
const {transaction}=require('../iam/transaction.cjs');
const {authentication,evaluate}=require('../iam/policy.cjs');
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};

async function read(db,id,write=false){
 const {rows:[row]}=await db.query(`SELECT p.workspace_id,p.archived_at,p.name,p.tracker_project_id,p.binding_revision::text,f.state,f.version::text
 FROM pm_workspace.projects p JOIN pm_workspace.project_foundations f ON f.project_id=p.id
 WHERE p.id=$1 ${write?'FOR UPDATE OF f FOR SHARE OF p':''}`,[id]);
 if(!row)fail(404,'Project unavailable');
 if(write && row.archived_at)fail(409,'Archived Project');
 return row;
}

// Caller holds the IAM transaction and has authorised the command.
async function commit(db,id,row,actor,version,command){
 if(version!==row.version)fail(409,'Foundation changed. Reload before review.');
 const state=structuredClone(row.state);
 if(state.migrationPending && command.type!=='migrate')fail(409,'Migration review required');
 const {rows}=await db.query(`SELECT id,content FROM pm_workspace.features
 WHERE parent_project_id=$1 AND workspace_id=$2 ORDER BY id ${command.type==='migrate'?'FOR SHARE':''}`,[id,row.workspace_id]);
 const producer=command.type==='migrate'?(await db.query('SELECT shared_foundation_feature_id FROM pm_workspace.projects WHERE id=$1',[id])).rows[0].shared_foundation_feature_id:null;
 const event=require('./lifecycle.cjs').apply(state,command,{id,actor,producer,features:rows,at:new Date().toISOString()});
 return persist(db,id,actor,version,state,event);
}
async function persist(db,id,actor,version,state,event){
 // Keep the approved revision immutable. Rebuild the current implementation
 // appendix in the same transaction as its receipts and observations.
 if(state.head){
  state.implementationDocumentation=['# Implementation status for Foundation v'+state.head,
   ...state.work.map(w=>[
    '## '+w.key+' (v'+w.revision+')',w.status,
    w.publication?.trackerId?'OpenProject #'+w.publication.trackerId+' in destination #'+w.destination:'Awaiting publication',
    w.tests&&'Regression requirements\n'+w.tests,
    w.affected?.length&&'Affected Features '+w.affected.join(', '),
    w.evidence?.integration_sha&&'Integration '+w.evidence.integration_sha
   ].filter(Boolean).join('\n\n'))
  ].join('\n\n');
 }
 const result=await db.query(`UPDATE pm_workspace.project_foundations SET state=$3,version=version+1
 WHERE project_id=$1 AND version=$2 RETURNING version::text`,[id,version,state]);
 if(!result.rowCount)fail(409,'Stale Foundation');
 await db.query('INSERT INTO pm_workspace.foundation_events(project_id,version,actor,event) VALUES($1,$2,$3,$4)',
  [id,result.rows[0].version,actor,event]);
 return {version:result.rows[0].version,state,event};
}

function create({pool,load,analyse}){
 return async function handle(context,method,path,body={}){
  const match=/^\/api\/projects\/([a-f0-9-]{36})\/foundation$/i.exec(path);
  if(!match)return undefined;
  const id=match[1].toLowerCase(),actor=context.actorId;
  return transaction(pool,async db=>{
   await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
   const auth=await load(context)(db,actor);
   if(authentication(auth,false)||auth.identity.id!==actor||auth.serviceAuthority)fail(403,'Access denied');
   const row=await read(db,id,method==='POST');
   if(!evaluate(auth,{operation:'projects.create',scope:{workspaceId:row.workspace_id},interfaceAction:true}).allowed)
    fail(403,'Project management required');
   if(method==='GET'){
    const history=(await db.query('SELECT version,actor,recorded_at,event FROM pm_workspace.foundation_events WHERE project_id=$1 AND version<=$2 ORDER BY version',[id,row.version])).rows;
    const input=await require('./runtime.cjs').inputs(db,id);
    const analysisProgress=!row.state.head&&await require('./checkpoints.cjs').open({id,workspaceId:row.workspace_id,
     version:row.version,stamp:input.stamp,model:require('../runtime.cjs').current().chatModel}).status();
    return {state:row.state,version:row.version,history,discoveryDigest:row.state.discovery&&require('./revision.cjs').digest(row.state.discovery),
     brownfield:input.repositories.length>0||!!row.state.discovery,archived:!!row.archived_at,analysisProgress,
     destination:row.tracker_project_id,bindingRevision:row.binding_revision,
     migration:row.state.migrationPending?await require('./bridge.cjs').migrationPreview(db,id):null};
   }
   if(method!=='POST'||!['discover','correct','approveDiscovery'].includes(body.action))
    fail(400,'Unknown Foundation operation');
   if(row.version!==body.version||row.state.migrationPending)fail(409,'Reload or reconcile the Foundation');
   const command={type:body.action,digest:body.digest,reason:body.reason};
   if(body.action==='discover'){
    if(row.state.head||row.state.drafts.length)fail(409,'Architecture already established or proposed');
    command.report=await analyse(db,id,context);
   }
   if(body.action==='approveDiscovery'){
    // read(...,true) holds the parent against hierarchy repository edits.
    // Revalidate active document revisions as well as repository ownership.
    const current=await require('./runtime.cjs').inputs(db,id);
    if(current.stamp!==row.state.discovery?.inputStamp)
     fail(409,'Project sources changed. Analyse again.');
   }
   if(body.action==='correct')Object.assign(command,{topic:body.topic,answer:body.answer});
   return commit(db,id,row,actor,body.version,command);
  });
 };
}
module.exports={create,read,commit,persist};

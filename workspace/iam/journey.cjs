'use strict';
const {asContent}=require('./content.cjs');
function createJourney({trackerInstance,controlRoles=['iam_provisioner']}){
 if(typeof trackerInstance!=='string'||!trackerInstance)throw Error('Verified tracker instance required');
 return {
  async outline(context){
   const {db,claims,resource,input,operation}=context;
   if(resource.kind!=='journey.idea'||!input||Array.isArray(input)||Object.keys(input).some(k=>!['step','project_id','idea_id','expected_version','draft'].includes(k)))throw Error('Invalid scoped outline command');
   const actions={create:'requirements.edit',save:'requirements.edit',submit:'approval.submit'};
   if(actions[input.step]!==operation||input.idea_id!==resource.id||!Number.isSafeInteger(input.expected_version)||input.expected_version<0)throw Error('Outline action or resource mismatch');
   const binding=(await db.query('SELECT tracker_project_id FROM iam.tracker_project_links WHERE tracker_instance=$1 AND project_id=$2',[trackerInstance,claims.projectId])).rows;
   if(binding.length!==1||input.project_id!==undefined&&String(input.project_id)!==String(binding[0].tracker_project_id))throw Error('Native project binding unavailable or foreign');
   const project=binding[0].tracker_project_id;
   const responsibility=(await db.query('SELECT version FROM iam.resource_responsibilities WHERE project_id=$1 AND kind=$2 AND resource_id=$3 FOR UPDATE',[claims.projectId,resource.kind,resource.id])).rows[0];
   if(!responsibility||responsibility.version!==String(input.expected_version))throw Error('Stale outline responsibility');
   const changing=input.step!=='submit';
   if(changing&&(!input.draft||Array.isArray(input.draft)||typeof input.draft!=='object'||typeof input.draft.goal!=='string'||!input.draft.goal.trim()||JSON.stringify(input.draft).length>65536)||!changing&&Object.hasOwn(input,'draft'))throw Error('Save a bounded goal before submitting');
   const receipt=await asContent(context,async runtime=>{
    const current=(await runtime.query('SELECT version,state,draft FROM journey.ideas WHERE project_id=$1 AND id=$2 FOR UPDATE',[project,resource.id])).rows[0];
    const from=input.step==='create'?'absent':'drafting',to=input.step==='submit'?'outline_pending_approval':'drafting';
    if((current?.version??0)!==input.expected_version||(current?.state??'absent')!==from)throw Error('Stale outline or invalid transition');
    const draft=changing?input.draft:current.draft,version=input.expected_version+1;
    await runtime.query(`INSERT INTO journey.ideas(project_id,id,version,state,draft) VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(project_id,id) DO UPDATE SET version=excluded.version,state=excluded.state,draft=excluded.draft`,[project,resource.id,version,to,draft]);
    const result={project_id:Number(project),idea_id:resource.id,version,state:to};
    await runtime.query(`INSERT INTO journey.processed_events(project_id,idea_id,step,expected_version,request,receipt,actor)
     VALUES($1,$2,$3,$4,$5,$6,$7)`,[project,resource.id,input.step,input.expected_version,{...input,executionId:claims.executionId,serviceId:claims.serviceId},result,claims.userId]);
    return result;
   },{controlRoles});
   await db.query(`UPDATE iam.resource_responsibilities SET version=$4,approved_version=NULL,
    authors=CASE WHEN $5::boolean THEN array(SELECT DISTINCT unnest(authors||ARRAY[$6::uuid])) ELSE authors END,
    submitter_id=CASE WHEN $5::boolean THEN submitter_id ELSE $6::uuid END
    WHERE project_id=$1 AND kind=$2 AND resource_id=$3`,[claims.projectId,resource.kind,resource.id,String(receipt.version),changing,claims.userId]);
   return {receipt};
  }
 };
}
module.exports={createJourney};

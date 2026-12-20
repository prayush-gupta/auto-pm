'use strict';
const {createHash}=require('node:crypto');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function workIdentity(featureId,connectionId,externalId){
 if(!uuid.test(featureId??'')||!uuid.test(connectionId??'')||typeof externalId!=='string'||
    !externalId||externalId.length>240||/[\u0000-\u001f]/.test(externalId))
  throw Error('A connection-qualified work identity is required.');
 return 'im-'+createHash('sha256').update(JSON.stringify([featureId,connectionId,externalId])).digest('hex');
}
async function ownsWorkRepository(db,scope,job){
 let identity;
 try{identity=JSON.parse(job.correlation?.integration_work);}
 catch{return false;}
 if(!identity||job.work_package?.project_id!==scope.featureId||job.work_package.id!==
    workIdentity(scope.featureId,identity.connectionId,identity.externalId))return false;
 const {rows}=await db.query(`SELECT 1 FROM iam.integration_work w
  JOIN iam.integration_connections c ON c.id=w.connection_id AND c.project_id=w.project_id AND c.status='verified'
  JOIN pm_workspace.project_repositories r ON r.project=w.project_id
  WHERE w.project_id=$1 AND w.feature_id=$2 AND w.connection_id=$3 AND w.external_id=$4 AND r.repository_id=$5`,
  [scope.projectId,scope.featureId,identity.connectionId,identity.externalId,job.repository?.repository_id]);
 return rows.length===1;
}
module.exports={workIdentity,ownsWorkRepository};

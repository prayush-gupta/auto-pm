'use strict';
// Explicit repositories remain authoritative. Managed greenfield repositories
// are created only after the OpenProject project number is known.
async function ensure(db,p,call){
 const settings=p.content.settings||{};
 if(settings.repositoryId)return null;
 const runId=p.content.bootstrap?.runId;
 const run=runId?(await db.query('SELECT intake FROM pm_planning.bootstrap_runs WHERE id=$1 AND project_id=$2',[runId,p.id])).rows[0]:null;
 if(run?.intake?.repository||settings.repositoryUrl)return null;
 const projectId=require('../planning-setup.cjs').destination(p.content);
 if(!projectId)return null;
 const receipt=await (call||require('./engine.cjs').runner)('repository',{project_id:projectId,workspace_id:p.id,name:p.name});
 if(receipt.project_id!==projectId||receipt.workspace_id!==p.id||receipt.repository_id!=='openproject-'+projectId||! /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(receipt.base_sha))throw Error('Default repository identity was not confirmed');
 p.content.settings={...settings,repositoryId:receipt.repository_id,baseBranch:'main',baseSha:receipt.base_sha,repositoryManaged:true,repositoryPath:receipt.path};
 await require('../journey.cjs').save(db,p,'foundation','Created default project code repository',{repositoryId:receipt.repository_id,path:receipt.path});
 return receipt;
}
module.exports={ensure};

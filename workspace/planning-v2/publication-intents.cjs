'use strict';
const {randomUUID}=require('node:crypto'),{hash}=require('../planning-modes.cjs');
function uncertain(){return Object.assign(Error('Earlier tracker write is unresolved. Reconcile its marker before creating again.'),{code:'PUBLICATION_RECONCILIATION_REQUIRED'});}
async function reserve(db,resourceId,runId,payload){
 const token=randomUUID(),digest=hash(payload);
 const row=(await db.query(`INSERT INTO pm_proposal.write_intents(resource_id,run_id,payload_hash,state,owner_token,payload)
 VALUES($1,$2,$3,'pending',$4,$5) ON CONFLICT(resource_id) DO NOTHING RETURNING *`,[resourceId,runId,digest,token,payload])).rows[0];
 if(row)return row;
 const prior=(await db.query('SELECT * FROM pm_proposal.write_intents WHERE resource_id=$1',[resourceId])).rows[0];
 if(prior.payload_hash!==digest)throw Object.assign(Error('Published resource needs an approved amendment'),{code:'PUBLICATION_AMENDMENT_REQUIRED'});
 // Pending may belong to a live worker; no takeover without reconciliation.
 throw uncertain();
}
async function sent(db,intent){
 const result=await db.query(`UPDATE pm_proposal.write_intents SET state='sent',updated_at=clock_timestamp()
 WHERE resource_id=$1 AND owner_token=$2 AND state='pending'`,[intent.resource_id,intent.owner_token]);
 if(result.rowCount!==1)throw uncertain();
}
async function resolve(db,resourceId,externalId){
 await db.query(`UPDATE pm_proposal.write_intents SET state='resolved',external_id=$2,updated_at=clock_timestamp()
 WHERE resource_id=$1 AND state IN ('pending','sent','resolved')`,[resourceId,externalId]);
}
async function conflict(db,resourceId,detail){await db.query("UPDATE pm_proposal.write_intents SET state='conflict',detail=$2,updated_at=clock_timestamp() WHERE resource_id=$1",[resourceId,detail]);}
async function amendment(db,resourceId,runId,payload,projectId,previousBaseline){
 const token=randomUUID(),digest=hash(payload);
 const prior=(await db.query('SELECT * FROM pm_proposal.write_intents WHERE resource_id=$1',[resourceId])).rows[0];
 if(prior&&prior.state!=='resolved')throw uncertain();
 await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[projectId,'planning-publication','Prepared approved publication amendment',{resourceId,runId,previousIntent:prior||null,previousBaseline,nextPayloadHash:digest}]);
 const row=(await db.query(`INSERT INTO pm_proposal.write_intents(resource_id,run_id,payload_hash,payload,state,owner_token)
 VALUES($1,$2,$3,$4,'pending',$5) ON CONFLICT(resource_id) DO UPDATE SET run_id=excluded.run_id,payload_hash=excluded.payload_hash,payload=excluded.payload,state='pending',owner_token=excluded.owner_token,detail=NULL,updated_at=clock_timestamp()
 WHERE pm_proposal.write_intents.state='resolved' RETURNING *`,[resourceId,runId,digest,payload,token])).rows[0];
 if(!row)throw uncertain();return row;
}
module.exports={reserve,sent,resolve,conflict,uncertain,amendment};

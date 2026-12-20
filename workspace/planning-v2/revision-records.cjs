'use strict';
const {randomUUID}=require('node:crypto'),{hash}=require('../planning-modes.cjs');
async function record(db,run){
 const digest=hash(run.output);
 if(run.revision!==digest)throw Error('Planning content does not match its reviewed digest');
 const row=(await db.query(`INSERT INTO pm_proposal.revisions(id,run_id,digest,output,snapshot)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(run_id,digest) DO NOTHING RETURNING id`,[randomUUID(),run.id,digest,run.output,run.snapshot])).rows[0]||
 (await db.query('SELECT id FROM pm_proposal.revisions WHERE run_id=$1 AND digest=$2',[run.id,digest])).rows[0];
 return {revisionId:row.id,contentDigest:digest};
}
async function verify(db,run){
 if(!run.approval?.revisionId||run.approval.contentDigest!==run.revision||hash(run.output)!==run.revision)throw Error('Approve the exact immutable planning revision');
 const row=(await db.query('SELECT 1 FROM pm_proposal.revisions WHERE id=$1 AND run_id=$2 AND digest=$3',[run.approval.revisionId,run.id,run.revision])).rows[0];
 if(!row)throw Error('Approved planning revision is missing');
}
module.exports={record,verify};

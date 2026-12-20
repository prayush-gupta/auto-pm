'use strict';
const {transaction}=require('./transaction.cjs'),{hash,append}=require('./audit.cjs');
const UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function createBackfill({pool,authorize,verifyProvider,audit=append}){
 if(!pool||typeof authorize!=='function'||typeof verifyProvider!=='function')throw Error('Separately authorized migration dependencies required');
 async function run({actorId,records,dryRun=true,limit=100}){
  if(!UUID.test(actorId)||!Array.isArray(records)||!Number.isSafeInteger(limit)||limit<1||limit>1000)throw Error('Invalid migration batch');
  const seen=new Set();
  for(const r of records){
   if(!r||!['provider','owner'].includes(r.kind)||!UUID.test(r.userId)||typeof r.sourceKey!=='string'||!r.sourceKey||r.sourceKey.length>500||seen.has(r.sourceKey))throw Error('Invalid or duplicate mapping');
   if(r.kind==='provider'&&(!r.issuer||!r.subject)||r.kind==='owner'&&(!UUID.test(r.projectId)||!r.resourceKind||!r.resourceId||typeof r.version!=='string'))throw Error('Incomplete mapping');seen.add(r.sourceKey);
  }
  if(await authorize({actorId,dryRun})!==true)throw Error('Migration authorization denied');
  const results=[];
  for(const record of records.slice(0,limit)){
   try{results.push(await transaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:administration',0))");
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['iam:backfill:'+record.sourceKey]);
    if(await authorize({actorId,dryRun,db})!==true)throw Error('Migration authorization denied');
    const digest=hash(record),prior=(await db.query("SELECT * FROM iam.migration_journal WHERE step='identity-ownership-v32' AND source_key=$1",[record.sourceKey])).rows[0];
    if(prior){if(prior.input_hash!==digest)throw Error('Mapping conflicts with completed step');return {sourceKey:record.sourceKey,status:'already_completed'};}
    const user=(await db.query('SELECT protected_recovery,lifecycle FROM pm_workspace.users WHERE identity_id=$1 FOR UPDATE',[record.userId])).rows[0];
    if(!user||user.protected_recovery||user.lifecycle==='anonymised')throw Error('Protected or unavailable mapping identity');
    if(record.kind==='provider'){
     const verified=await verifyProvider(record);
     if(verified?.userId!==record.userId||verified.issuer!==record.issuer||verified.subject!==record.subject)throw Error('Verified immutable identity mapping required');
     const links=(await db.query('SELECT * FROM iam.provider_links WHERE user_id=$1 AND issuer=$2 OR issuer=$2 AND subject=$3 FOR UPDATE',[record.userId,record.issuer,record.subject])).rows;
     if(links.some(l=>l.user_id!==record.userId||l.subject!==record.subject))throw Error('Provider mapping conflict');
     if(!dryRun&&!links.length)await require('./lifecycle.cjs').linkProvider(db,{userId:record.userId,issuer:record.issuer,subject:record.subject,verifiedIdentity:verified});
    }else{
     const resource=(await db.query('SELECT owner_id,version FROM iam.resource_responsibilities WHERE project_id=$1 AND kind=$2 AND resource_id=$3 FOR UPDATE',[record.projectId,record.resourceKind,record.resourceId])).rows[0];
     if(!resource||resource.version!==record.version||resource.owner_id&&resource.owner_id!==record.userId)throw Error('Ownership or version conflict');
     if(!dryRun)await db.query('UPDATE iam.resource_responsibilities SET owner_id=$4 WHERE project_id=$1 AND kind=$2 AND resource_id=$3',[record.projectId,record.resourceKind,record.resourceId,record.userId]);
    }
    const result={sourceKey:record.sourceKey,status:dryRun?'validated':'completed'};
    if(!dryRun){
     await db.query("INSERT INTO iam.migration_journal(step,source_key,input_hash,result) VALUES('identity-ownership-v32',$1,$2,$3)",[record.sourceKey,digest,JSON.stringify(result)]);
     await audit(db,{actorId,operation:'migration.backfill',resource:record.sourceKey,decision:'allowed',correlationId:require('node:crypto').randomUUID(),payload:{status:'completed',kind:record.kind}});
    }
    return result;
   }));}catch(error){results.push({sourceKey:record.sourceKey,status:'conflict',reason:error.message});}
  }
  return {dryRun,processed:results.length,remaining:Math.max(0,records.length-results.length),results};
 }
 return {run};
}
module.exports={createBackfill};

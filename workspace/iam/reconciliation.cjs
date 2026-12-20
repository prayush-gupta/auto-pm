'use strict';
const {canonical}=require('./audit.cjs');
function compare(account,observed) {
 if(!account.managed||account.protected)return {status:'excluded',changes:[]};
 if(!observed)return {status:'unverified',changes:[],retryable:true};
 // Provider disablement is authoritative; never propose a re-enable correction.
 if(observed.enabled===false&&account.desired.enabled===true)return {status:'independently_disabled',changes:[]};
 const keys=['enabled','roleId','resourceId'];
 const changes=keys.filter(k=>Object.hasOwn(account.desired,k)&&canonical(account.desired[k])!==canonical(observed[k])).map(key=>({key,desired:account.desired[key],observed:observed[key]}));
 return {status:changes.length?'drift':observed.excessPrivilege===true?'excess_privilege':'verified',changes,...(observed.excessPrivilege===true?{excessPrivilege:true}:{})};
}
async function reconcile(account,{adapter,mode='observe',authorizeCorrection,audit}) {
 if(!['observe','dry-run','correct'].includes(mode))throw Error('Unsupported reconciliation mode');
 if(!account.managed||account.protected)return compare(account,null);
 let observed;
 try{observed=await adapter.observe(account.externalId);}catch{return {status:'retryable_failure',retryable:true,errorCode:'INTEGRATION_UNAVAILABLE',changes:[]};}
 const result=compare(account,observed);
 if(mode!=='correct'||result.status!=='drift')return result;
 if(typeof adapter.supportsChanges==='function'&&await adapter.supportsChanges(account.externalId,result.changes)!==true)return {...result,status:'manual_verification_required'};
 if(typeof authorizeCorrection!=='function'||await authorizeCorrection(account,result)!==true)throw Error('Correction not authorized');
 if(typeof audit!=='function')throw Error('Audited correction required');
 await audit({operation:'reconciliation.attempt',system:account.system,externalId:account.externalId});
 try {
  await adapter.apply(account.externalId,result.changes);
  const verified=compare(account,await adapter.observe(account.externalId));
  await audit({operation:'reconciliation.result',status:verified.status,system:account.system,externalId:account.externalId});
  return verified;
 } catch {
  await audit({operation:'reconciliation.result',status:'retryable_failure',system:account.system,externalId:account.externalId});
  return {status:'retryable_failure',retryable:true,errorCode:'INTEGRATION_UNAVAILABLE',changes:result.changes};
 }
}
function directAccessReadiness(evidence) {
 const required=['nativeIsolation','minimumPermissions','sessionRevocation','tokenRevocation','revocationLatency','excessDetection','governance','g4Approval'];
 return {enabled:required.every(k=>evidence?.[k]===true),missing:required.filter(k=>evidence?.[k]!==true)};
}
module.exports={compare,reconcile,directAccessReadiness};

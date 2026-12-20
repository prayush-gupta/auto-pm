'use strict';
const {intersect}=require('./gateway.cjs');
const {evaluate}=require('./policy.cjs');
function createInferenceAdapter({engine,loadAuthority,resolveKey}){
 if(typeof engine?.infer!=='function'||typeof loadAuthority!=='function'||typeof resolveKey!=='function')throw Error('Protected inference dependencies required');
 return async({claims,resource,input,signal})=>{
  if(!input||Object.keys(input).some(k=>k!=='prompt')||typeof input.prompt!=='string')throw Error('Only an inference prompt is accepted');
  const check=async()=>{
   const key=await resolveKey(claims.kid),now=Math.floor(Date.now()/1000);
   if(!key||key.revoked||key.validUntil<=now||!Number.isInteger(claims.exp)||claims.exp<=now)throw Error('Inference credential expired or revoked');
   const state=await loadAuthority(claims);
   if(state?.valid!==true)throw Error('Inference authority unavailable');
   intersect(state.execution,claims,'documents.generate',resource.id);
   if(!evaluate(state.snapshot,{operation:'documents.generate',scope:state.execution,resource}).allowed)throw Error('Current inference identity denied');
  };
  return engine.infer({prompt:input.prompt},{check,signal,projectId:claims.projectId});
 };
}
module.exports={createInferenceAdapter};

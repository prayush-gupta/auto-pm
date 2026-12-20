'use strict';
const {requiresRecovery}=require('./inference-disposition.cjs');
async function correct(snapshot,invoke,pause=async()=>{}){
 let error;
 // A pinned model still needs feedback on rejected content. Provider and
 // uncertain-call failures retain their explicit recovery boundary.
 for(let attempt=0;attempt<snapshot.config.attempts;attempt++){
  try{return await invoke(attempt,error?.message);}
  catch(e){
   error=e;
   if(requiresRecovery(e)||e.code?.startsWith('PROMPT_'))throw e;
   if(attempt+1<snapshot.config.attempts)await pause(attempt);
  }
 }
 if(error.code==='PLANNING_CONTENT_INVALID'){error.validationCode=error.code;error.code='CORRECTION_ATTEMPTS_EXHAUSTED';}
 error.code=error.code||'CORRECTION_ATTEMPTS_EXHAUSTED';throw error;
}
module.exports={correct};

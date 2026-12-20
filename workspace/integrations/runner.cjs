'use strict';
const tools={'executor.opencode':'opencode','executor.codex':'codex','executor.claude-code':'claude','executor.antigravity':'antigravity'};
const unavailable=()=>Object.assign(Error('The isolated managed Runner profile is unavailable.'),{safe:true,code:'RUNNER_UNAVAILABLE'});
async function runLocal({scope,authority,connection,mode,command,operation,signal,launchAuthorized},
 {settings=require('../runtime.cjs').current(),request=fetch}={}){
 const cfg=settings;
 const executor=tools[connection.providerId];
 if(!cfg.runnerToken||!executor)throw unavailable();
 const response=await request(cfg.runnerUrl+'/v1/integrations/process',{
  method:'POST',redirect:'error',signal,headers:{Authorization:'Bearer '+cfg.runnerToken,'Content-Type':'application/json'},
  body:JSON.stringify({scope,job:authority.job,executor,mode,command,operation,launchAuthorized,
   requestKey:authority.operation?.requestKey,connectionId:connection.connectionId})
 });
 if(!response.ok)throw unavailable();
 return response.json();
}
module.exports={runLocal};

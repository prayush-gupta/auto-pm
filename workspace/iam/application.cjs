'use strict';
// Shared by the normal HTTP runtime and disposable connected qualification.
// All handlers and native bindings are operator-owned dependencies.
const {transaction}=require('./transaction.cjs');
const auditLog=require('./audit.cjs');
function createApplication({pool,promptPool,executionAuthority,refreshProvider,operations={},resolveBinding,onRunnerDenied,verifyCredential,outbox,adapters={}}){
 if(!pool||!executionAuthority||!['resolveKey','resolveResource','issuerKey'].every(k=>typeof executionAuthority[k]==='function'))throw Error('Application execution authority required');
 const resolveKey=executionAuthority.resolveKey;
 const resolveResource=(db,args)=>executionAuthority.resolveResource(db,{...args,projectId:args.claims?.projectId??args.projectId});
 const loadAuthority=require('./authority.cjs').loader(pool,{refreshProvider});
 const audit=event=>transaction(pool,db=>auditLog.append(db,event));
 const dispatch=require('./dispatch.cjs').createDispatcher({pool,resolveKey,resolveResource,loadAuthority,operations});
 const tools=require('./tool-http.cjs').createToolHandler({resolveKey,resolveResource,loadAuthority,dispatch,audit});
 const runner=resolveBinding?require('./runner-http.cjs').createRunnerAuthority({resolveKey,loadAuthority:claims=>loadAuthority(null,claims),resolveResource:args=>transaction(pool,db=>resolveResource(db,args)),resolveBinding,audit,prompts:promptPool?require('../project-prompts/runner.cjs').create({pool:promptPool}):undefined,onDenied:onRunnerDenied}):null;
 const worker=outbox?require('./outbox.cjs').createWorker({pool,resolveKey,resolveResource,loadAuthority,adapters:outbox.adapters,resolveCredential:outbox.resolveCredential}):null;
 // Resolve the active key on each request so rotation never leaves an old issuer cached.
 async function keyed(factory,req,res,extra={}){const key=await executionAuthority.issuerKey();return factory({pool,resolveKey,resolveResource,loadAuthority,...key,...extra})(req,res);}
 const paths=new Map([
  ['/api/iam/tools',['/v1/tools',tools]],
  ['/api/iam/runner/authority',['/v1/runner/authority',runner]],
  ['/api/iam/runner/prompt',['/v1/runner/prompt',runner]],
  ['/api/iam/orchestration/authorize',['/v1/orchestration/authorize',(req,res)=>keyed(require('./orchestration.cjs').createOrchestration,req,res)]],
  ['/api/iam/orchestration/callback',['/v1/orchestration/callback',(req,res)=>keyed(require('./orchestration.cjs').createOrchestration,req,res)]],
  ['/api/iam/scheduled-executions',['/v1/scheduled-executions',verifyCredential?(req,res)=>keyed(require('./service-http.cjs').createServiceHandler,req,res,{verifyCredential}):null]]
 ]);
 for(const target of [...paths.values()])paths.set(target[0],target);
 async function http(req,res){
  const target=paths.get(new URL(req.url,'http://application.invalid').pathname);if(!target)return false;
  const original=req.url;
  try{if(!target[1])throw Error('Qualified application binding unavailable');req.url=target[0];await target[1](req,res);}
  catch{if(!res.headersSent){res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:'Application authority unavailable'}));}else res.end();}
  finally{req.url=original;}
  return true;
 }
 return {http,dispatch,worker,adapters,loadAuthority,resolveResource};
}
module.exports={createApplication};

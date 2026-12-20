'use strict';
const {adapter,failure,pending,requireValue,success,uncertain}=require('./common.cjs');
const {SHA,ID,executionScope,attempt,task,safeChecks,approvedRepo,pullReceipt}=require('./execution.cjs');
const MAX_OUTPUT=2*1024*1024;

function parseOutput(stdout,format){
 if(typeof stdout!=='string'||Buffer.byteLength(stdout)>MAX_OUTPUT)return null;
 const lines=format==='json'?[stdout]:stdout.trim().split(/\r?\n/);
 try{
  const values=lines.map(line=>JSON.parse(line));
  return values.every(value=>value&&typeof value==='object'&&!Array.isArray(value))?values:null;
 }catch{return null;}
}
const drivers=[
 {id:'opencode',label:'OpenCode',tool:'opencode',edition:'CLI 1.19.6 / 2.1.3',version:/(?<![0-9.])(?:1\.19\.6|2\.1\.3)\b/,
  help:['run','--help'],flags:['--format','--dir','--pure','--model'],format:'ndjson',
  command:(cwd,brief,model,version)=>version==='2.1.3'?
   {args:['run','--standalone','--format','json','--model',model,'--',brief]}:
   ({args:['run','--pure','--format','json','--dir',cwd,'--model',model,'--',brief]}),
  identity:event=>event.sessionID,
  terminal:event=>event.type==='error'?'failed':event.type==='step_finish'&&event.part?.reason==='stop'?'complete':undefined},
 {id:'codex',label:'Codex',tool:'codex',edition:'CLI 0.175.0 / 0.176.0',version:/\b0\.(?:175|176)\.0\b/,
  help:['exec','--help'],flags:['--json','--cd','--sandbox'],auth:['login','status'],authenticated:output=>/Logged in using|Logged in via/i.test(output),
  format:'ndjson',command:(cwd,brief,model)=>({args:['-a','never','exec','--json','--sandbox','workspace-write','--cd',cwd,...(model?['--model',model]:[]),'-'],stdin:brief}),
  identity:event=>event.type==='thread.started'?event.thread_id:undefined,
  terminal:event=>event.type==='turn.completed'?'complete':event.type==='turn.failed'?'failed':undefined},
 {id:'claude-code',label:'Claude Code',tool:'claude',edition:'CLI 2.1.118 / 2.1.341',version:/\b2\.1\.(?:118|341)\b/,
  help:['--help'],flags:['--print','--output-format','--permission-mode'],auth:['auth','status'],
  authenticated:output=>parseOutput(output,'json')?.[0]?.loggedIn===true,
  format:'ndjson',command:(_cwd,brief,model)=>({args:['--print','--verbose','--output-format','stream-json','--permission-mode','acceptEdits',...(model?['--model',model]:[])],stdin:brief}),
  identity:event=>event.session_id,
  terminal:event=>event.type==='result'?(event.subtype==='success'&&!event.is_error?'complete':'failed'):undefined},
 {id:'antigravity',label:'Google Antigravity',tool:'antigravity',edition:'agy CLI 1.5.22',version:/\b1\.5\.22\b/,
  help:['--help'],flags:['--print','--output-format','--mode','--sandbox'],auth:['usage','--json'],
  authenticated:output=>{const report=parseOutput(output,'json')?.[0];return report?.status==='SUCCESS'&&!report.error&&Array.isArray(report.command?.data?.groups);},
  format:'json',command:(_cwd,brief,model)=>({args:['--mode','accept-edits','--sandbox','--output-format','json',...(model?['--model',model]:[]),'--print',brief]}),
  identity:event=>event.conversation_id,
  terminal:event=>event.finished_reason?'failed':event.status==='SUCCESS'?'complete':event.status?'failed':undefined}
];

function local(driver){
 async function call(ctx,scope,tool,args,extra){
  return ctx.runLocal({tool,args,cwd:scope.worktree,...extra});
 }
 async function git(ctx,scope,args){
  const result=await call(ctx,scope,'git',args);
  return result?.exitCode===0&&typeof result.stdout==='string'?result.stdout.trim():null;
 }
 async function checkWorktree(ctx,scope){
  const root=await git(ctx,scope,['rev-parse','--show-toplevel']);
  const branch=await git(ctx,scope,['symbolic-ref','--quiet','--short','HEAD']);
  requireValue(root===scope.worktree&&branch===scope.branch,'WORKTREE_SCOPE','The managed worktree must be on the frozen attempt branch.');
 }
 async function capability(ctx,scope){
  const version=await call(ctx,scope,driver.tool,['--version']);
  const help=await call(ctx,scope,driver.tool,driver.help);
  const standalone=driver.id==='opencode'&&driver.version.exec(version?.stdout??'')?.[0]==='2.1.3';
  const flags=standalone?['--format','--model','--standalone']:driver.flags;
  requireValue(version?.exitCode===0&&driver.version.test(version.stdout??'')&&help?.exitCode===0&&
   flags.every(flag=>help.stdout?.includes(flag)),'CLI_UNAVAILABLE','The pinned CLI or its required capabilities are unavailable.');
  if(driver.auth){
   const auth=await call(ctx,scope,driver.tool,driver.auth);
   requireValue(auth?.exitCode===0&&driver.authenticated(auth.stdout??''),'CLI_AUTH_REQUIRED','Authenticate the managed CLI identity.');
  }
  if(driver.id==='opencode'){
   const job=scope.approved.job;
   const providers=job.policy?.allowed_providers;
   requireValue(providers?.length===1&&providers[0]==='ollama'&&job.policy.cloud_authorized===false&&
    !job.key_id&&typeof job.model==='string'&&!/[:-]cloud$/i.test(job.model)&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(job.model),
    'OPENCODE_LOCAL_POLICY','OpenCode requires the approved local model and local-only policy.');
   const provider=require('../local-inference.cjs').provider(job);
   const model=provider+'/'+job.model;
   const models=await call(ctx,scope,driver.tool,standalone?['models','--standalone']:['models',provider,'--pure']);
   requireValue(models?.exitCode===0&&(models.stdout??'').split(/\r?\n/).some(line=>line.trim()===model),
    'OPENCODE_MODEL_UNAVAILABLE','The managed local OpenCode profile does not expose the approved model.');
   return {version:driver.version.exec(version.stdout)[0],authentication:'approved-local-provider',model};
  }
  const model=scope.approved.job?.correlation?.executor_model;
  if(model)requireValue(['codex','claude-code','antigravity'].includes(driver.id)&&help.stdout.includes('--model')&&
   /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(model),'CLI_MODEL','The managed CLI cannot select this model.');
  return {version:driver.version.exec(version.stdout)[0],authentication:'checked',...(model?{model}:{})};
 }
 async function result(ctx,scope,operation,reply,record){
  const receipt={...operation.receipt,providerOperationId:operation.id};
  if(!reply)return uncertain('The managed process outcome is unknown.',receipt);
  if(reply.handle!==undefined){
   if(!ID.test(reply.handle)||receipt.externalId&&receipt.externalId!==reply.handle)
    return uncertain('The process handle does not match the reserved attempt.',receipt);
   receipt.externalId=reply.handle;
  }
  const events=parseOutput(reply.stdout,driver.format);
  const partial=!events&&driver.format==='ndjson'&&typeof reply.stdout==='string'?
   reply.stdout.slice(0,MAX_OUTPUT).split(/\r?\n/).flatMap(line=>parseOutput(line,'json')??[]):[];
  if(Number.isSafeInteger(reply.elapsedSeconds)&&reply.elapsedSeconds>=0)receipt.elapsedSeconds=reply.elapsedSeconds;
  const latest=events?.at(-1);
  if(driver.id==='opencode'){
   const progress=events?.findLast(e=>['discovery','edit_reported','test_command','tool_completed',
    'tool_failed','retry_completed','repeated_failure','no_confirmed_edit','repeated_truncation'].includes(e.progress));
   if(progress)receipt.progress=progress.progress;
  }
  const failureEvent=events?.findLast(e=>['authentication','permission','rate_limit','timeout','network','executor'].includes(e.failureCategory));
  if(failureEvent)receipt.failureCategory=failureEvent.failureCategory;
  if(['command_execution','file_change','repository_read'].includes(latest?.activity))receipt.activity=latest.activity;
  else if(['thread.started','turn.started','turn.completed','turn.failed','step_start','step_finish','result','error'].includes(latest?.type))
   receipt.activity=latest.type;
  if(['result','turn.completed'].includes(latest?.type)){
   for(const key of ['input_tokens','output_tokens','cached_input_tokens']){
    const count=latest.usage?.[key];
    if(Number.isSafeInteger(count)&&count>=0)receipt[key]=count;
   }
   if(Number.isFinite(latest.total_cost_usd)&&latest.total_cost_usd>=0)receipt.reportedCostUsd=latest.total_cost_usd;
  }
  const identities=new Set((events??partial).map(driver.identity).filter(Boolean));
  if(reply.sessionId)identities.add(reply.sessionId);
  if(identities.size>1||[...identities].some(id=>!ID.test(id)||receipt.sessionId&&receipt.sessionId!==id))
   return uncertain('The CLI session identity changed.',receipt);
  if(identities.size)receipt.sessionId=[...identities][0];
  if(['timeout','unknown','stopping','cancelled','blocked'].includes(reply.status))receipt.activity=reply.status;
  if(record)await ctx.record(receipt);
  if(reply.status==='blocked'){
   const question=events?.find(event=>typeof event.question==='string')?.question;
   if(question&&question.length<=601)return pending({status:'blocked',question},receipt);
   return uncertain('Review the retained blocker evidence.',receipt);
  }
  if(reply.status==='cancelled')return {...failure('CLI_RUN_CANCELLED','The execution was stopped or its approval no longer permits work.'),receipt};
  if(['unknown','timeout','stopping'].includes(reply.status))return uncertain('The managed process outcome is unknown.',receipt);
  if(['queued','running'].includes(reply.status))return pending({status:reply.status},receipt);
  const outcomes=(events??[]).map(driver.terminal).filter(Boolean);
  if((Number.isInteger(reply.exitCode)&&reply.exitCode!==0)||outcomes.includes('failed'))
   return {...failure('CLI_RUN_FAILED','The managed CLI reported a failed run.'),receipt};
  if(reply.exitCode!==0||!receipt.sessionId||outcomes.at(-1)!=='complete')
   return uncertain('The CLI did not return a verified terminal event.',receipt);
  await checkWorktree(ctx,scope);
  const head=await git(ctx,scope,['rev-parse','--verify','HEAD^{commit}']);
  const base=await git(ctx,scope,['merge-base',scope.baseSha,'HEAD']);
  const clean=await git(ctx,scope,['status','--porcelain','--untracked-files=all']);
  if(!SHA.test(head??'')||head===scope.baseSha||base!==scope.baseSha||clean!=='')
   return {...failure('GIT_EVIDENCE_REQUIRED','The approved branch must have a clean new commit descended from the frozen base.'),receipt};
  if(receipt.headSha&&receipt.headSha!==head)
   return {...failure('HEAD_CHANGED','The attempt head changed after its result was recorded.'),receipt};
  Object.assign(receipt,{branch:scope.branch,commitSha:head,headSha:head});
  if(reply.changes?.head===head&&typeof reply.changes.summary==='string'&&reply.changes.summary.length<=2000&&
     !/[\u0000-\u001f]/.test(reply.changes.summary))receipt.changes=reply.changes.summary;
  if(record)await ctx.record(receipt);
  let checks=[];
  if(scope.approved.githubRepository){
   const repository=approvedRepo(scope.approved.githubRepository);
   const repo=await ctx.github('getRepository',{});
   requireValue(repo?.full_name?.toLowerCase()===repository,'REPOSITORY_SCOPE','The GitHub binding does not match the frozen repository.');
   // Keep the CLI receipt immutable. Only a previously verified PR can move independently.
   if(receipt.prId){
    const select={repository,base:scope.base,head:scope.branch};
    async function read(sha){
     const pr=await ctx.github('getPullRequest',{prId:receipt.prId});
     const verified=pullReceipt(pr,{...select,sha});
     if(verified?.prId!==receipt.prId||!pr.merged&&pr.base.sha!==scope.baseSha||
        (pr.state!=='open'&&!pr.merged)||verified.headSha===scope.baseSha)return null;
     const merge=pr.merged===true&&pr.state==='closed'&&SHA.test(pr.merge_commit_sha??'')&&
      Number.isFinite(Date.parse(pr.merged_at))?{commit:pr.merge_commit_sha,at:pr.merged_at}:undefined;
     return {...verified,draft:!!pr.draft,pr,merge};
    }
    const current=await read();
    if(!current)return uncertain('The bound pull request could not be verified.',receipt);
    const observedHead=current.headSha;
    checks=safeChecks(await ctx.github('getChecks',{headSha:observedHead}),observedHead);
    const confirmed=await read(observedHead);
    if(!confirmed||JSON.stringify(current.merge)!==JSON.stringify(confirmed.merge))return uncertain('The pull request changed during verification.',receipt);
    return success({status:'completed',checks,observedHead,draft:confirmed.draft,...(confirmed.merge?{merge:confirmed.merge}:{}),delivery:await require('../delivery-proof.cjs').observe(ctx,confirmed.pr,scope.baseSha)},receipt);
   }
   const select={repository,base:scope.base,head:scope.branch,sha:head};
   const pulls=await ctx.github('findPullRequests',{head:repository.split('/')[0]+':'+scope.branch,base:scope.base});
   const matches=(Array.isArray(pulls)?pulls:[]).map(pr=>pullReceipt(pr,select)).filter(Boolean);
   const repair=scope.approved.job.inputs.remediation;
   if(repair&&matches.some(pr=>pr.prId!==repair.prId))return uncertain('The remediation pull request changed.',receipt);
   if(repair&&!matches.length&&record&&scope.approved.publication===head){
    const before=await ctx.github('getPullRequest',{prId:repair.prId});
    if(before.state!=='open'||before.base?.sha!==scope.baseSha||
       ![repair.head,head].includes(before.head?.sha)||pullReceipt(before,{...select,sha:before.head.sha})?.prId!==repair.prId)
      return uncertain('Recheck the failed pull request before publishing corrections.',receipt);
    const pushed=await ctx.publishBranch(head);
    const after=await ctx.github('getPullRequest',{prId:repair.prId});
    const verified=pullReceipt(after,select);
    if(pushed?.headSha!==head||verified?.prId!==repair.prId||after.state!=='open')
      return uncertain('The corrective push could not be confirmed.',receipt);
    matches.push(verified);
   }
   if(matches.length===0&&receipt.revision==='pr-requested')
    return uncertain('The original pull request creation could not be confirmed.',receipt);
   if(!repair&&matches.length===0&&record&&(scope.approved.publishedHeadSha===head||scope.approved.publication===head)){
    if(scope.approved.publication===head){
     const published=await ctx.publishBranch(head);
     if(published?.headSha!==head)return uncertain('The branch publication is not confirmed.',receipt);
    }
    const current=await approvedStart(ctx,scope);
    requireValue(current.approved.githubRepository===scope.approved.githubRepository&&
     (current.approved.publishedHeadSha===head||current.approved.publication===head),'HEAD_CHANGED','The published execution head changed.');
    receipt.revision='pr-requested';
    await ctx.record(receipt);
    const created=await ctx.github('createPullRequest',{head:scope.branch,base:scope.base,title:scope.work.title,
     body:'Approved Auto-PM execution attempt '+operation.id});
    const confirmed=pullReceipt(created,select);
    if(!confirmed)return uncertain('The pull request head could not be verified.',receipt);
    matches.push(confirmed);
   }
   if(matches.length===1){
    if(receipt.prId&&receipt.prId!==matches[0].prId)return uncertain('The pull request identity changed.',receipt);
    Object.assign(receipt,matches[0]);
    if(record)await ctx.record(receipt);
    checks=safeChecks(await ctx.github('getChecks',{headSha:head}),head);
    const observed=await ctx.github('getPullRequest',{prId:receipt.prId});
    const current=pullReceipt(observed,select);
    if(current?.prId!==receipt.prId||observed.base?.sha!==scope.baseSha||observed.state!=='open')return uncertain('The current pull request head changed.',receipt);
    return success({status:'completed',checks,draft:!!observed.draft},receipt);
   }else if(receipt.prId||matches.length>1)return uncertain('The current pull request could not be uniquely verified.',receipt);
  }
  return success({status:'completed',checks},receipt);
 }
 async function observe(ctx,scope,operation,record=false){
  // Empty args with an exact session selector ask Runner to read a retained process result.
  // Never pass a vendor resume or most-recent-session command for observation.
  const selector=operation.receipt?.externalId??operation.id;
  let reply;
  try{reply=await call(ctx,scope,driver.tool,[],{sessionId:selector});}
  catch{return uncertain('The reserved process could not be observed.',operation.receipt);}
  return result(ctx,scope,operation,reply,record);
 }
 async function verify(_input,ctx){
  const authority=ctx.configurationCheck?await ctx.authorize('read'):null;
  const scope=authority?.verification?{approved:authority,worktree:authority.worktree}:
   await executionScope(ctx,'read',{local:true});
  return success(await capability(ctx,scope));
 }
 async function approvedStart(ctx,scope){
  const current=await executionScope(ctx,'execute',{local:true,brief:true});
  requireValue(current.worktree===scope.worktree&&current.baseSha===scope.baseSha&&current.base===scope.base&&
   current.approved.job.correlation?.executor_model===scope.approved.job.correlation?.executor_model&&
   current.repositoryId===scope.repositoryId&&current.branch===scope.branch&&task(current)===task(scope)&&
   (driver.id!=='opencode'||current.approved.job.model===scope.approved.job.model&&
    require('node:util').isDeepStrictEqual(current.approved.job.correlation?.local_runtime,scope.approved.job.correlation?.local_runtime)&&
    JSON.stringify(current.approved.job.policy)===JSON.stringify(scope.approved.job.policy)&&!current.approved.job.key_id),
   'EXECUTION_SCOPE','Execution authority changed during preflight.');
  return current;
 }
 async function start(_input,ctx){
  const scope=await executionScope(ctx,'execute',{local:true,brief:true});
  const operation=attempt(ctx,scope.approved,true);
  const reconciled=await ctx.reconcile(receipt=>observe(ctx,scope,{...operation,receipt}));
  if(reconciled){
   if(reconciled.state==='succeeded'&&!reconciled.receipt?.prId&&scope.approved.publishedHeadSha===reconciled.receipt?.headSha)
    return observe(ctx,scope,{...operation,receipt:reconciled.receipt},true);
   return reconciled;
  }
  if(operation.receipt?.providerOperationId)return observe(ctx,scope,operation);
  requireValue(task(scope).length<=16000,'EXECUTION_BRIEF','The approved brief exceeds the managed CLI limit.');
  const installed=await capability(ctx,scope);
  await checkWorktree(ctx,scope);
  const head=await git(ctx,scope,['rev-parse','--verify','HEAD^{commit}']);
  const clean=await git(ctx,scope,['status','--porcelain','--untracked-files=all']);
  requireValue(head===(scope.approved.job.inputs.remediation?.head??scope.baseSha)&&clean==='','WORKTREE_SCOPE','The attempt worktree must start clean at the approved base commit.');
  const receipt={providerOperationId:operation.id,branch:scope.branch,executorVersion:installed.version,requestedModel:installed.model};
  await ctx.record(receipt);
  // Recheck after preflight, before the first task-bearing process invocation.
  await approvedStart(ctx,scope);
  const {args,stdin}=driver.command(scope.worktree,task(scope),installed.model,installed.version);
  requireValue(args.every(arg=>arg.length<=16000&&!arg.includes('\0')),'EXECUTION_BRIEF','The task exceeds the managed CLI argument limit.');
  try{
   const reply=await call(ctx,scope,driver.tool,args,stdin===undefined?{}:{stdin});
   return await result(ctx,scope,{...operation,receipt},reply,true);
  }catch{return uncertain('The launch or result acknowledgement was lost.',receipt);}
 }
 async function publish(_input,ctx){
  const scope=await executionScope(ctx,'publish',{local:true,brief:true});
  const operation=attempt(ctx,scope.approved,true);
  requireValue(scope.approved.publication&&operation.receipt?.commitSha===scope.approved.publication&&
   scope.approved.githubRepository,'PUBLICATION_SCOPE','Select the verified branch and commit.');
  return observe(ctx,scope,operation,true);
 }
 async function get(_input,ctx){
  const scope=await executionScope(ctx,'read',{local:true});
  return observe(ctx,scope,attempt(ctx,scope.approved,false));
 }
 return adapter({id:'executor.'+driver.id,dimension:'executor',label:driver.label,edition:driver.edition,
  transport:'local-cli',fields:[],capabilities:{cancelRun:false,resumeRun:false,automaticPullRequest:false,localWorktree:true}},
 {probe:verify,validateResource:verify,startRun:start,publishRun:publish,getRun:get,getResult:get});
}
module.exports=drivers.map(local);

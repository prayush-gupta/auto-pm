'use strict';
const {adapter,authorize,binding,digest,failure,field,pending,requireValue,success,uncertain}=require('./common.cjs');
const {executionScope,attempt,task,approvedRepo,pullReceipt,safeChecks}=require('./execution.cjs');
const BOT='copilot-swe-agent[bot]';
const issueId=value=>/^[1-9]\d{0,14}$/.test(String(value));
const assigned=issue=>issue?.assignees?.some(actor=>actor.login===BOT)===true;

async function repository(input,ctx,scope){
 const selected=approvedRepo(binding(input,ctx).repository);
 if(scope)requireValue(selected===approvedRepo(scope.approved.githubRepository),'REPOSITORY_SCOPE',
  'The bound GitHub repository differs from the frozen job.');
 const row=await ctx.github('getRepository',{});
 requireValue(row?.full_name?.toLowerCase()===selected&&row.has_issues===true&&row.archived===false&&
  row.disabled!==true&&row.permissions?.push===true,'COPILOT_REPOSITORY_UNAVAILABLE',
 'The bound repository must permit issue creation and Copilot assignment.');
 requireValue(row.copilotAvailable!==false,'COPILOT_UNAVAILABLE','Copilot assignment is disabled for the bound repository.');
 return {selected,availability:row.copilotAvailable===true?'verified':'confirmed-on-assignment'};
}
function marker(ctx,operation){
 return '<!-- auto-pm-attempt:'+digest(JSON.stringify([ctx.scope.workspaceId,ctx.scope.projectId,
  ctx.scope.featureId,ctx.connection.connectionId,operation.id]))+' -->';
}
function matchesIssue(row,note){
 return issueId(row?.number)&&!row.pull_request&&row.body?.split('\n').includes(note);
}
async function observe(ctx,scope,repo,operation,issue,record=false){
 const receipt={...operation.receipt,providerOperationId:operation.id,externalId:String(issue.number)};
 if(record)await ctx.record(receipt);
 if(!assigned(issue))return uncertain('The Copilot assignment could not be confirmed.',receipt);
 const {base,baseSha}=scope;
 const id=String(issue.number);
 const linked=new RegExp('(?:^|\\s)(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s+(?:#'+id+
  '|https://github\\.com/'+repo.replace(/\./g,'\\.')+'/issues/'+id+')(?![\\w/])','i');
 const isLinked=pr=>[BOT,'Copilot'].includes(pr?.user?.login)&&pr.user?.type==='Bot'&&linked.test(pr.body??'')&&
  pr.head?.ref?.startsWith('copilot/');
 const candidates=receipt.prId?[{number:receipt.prId}]:await ctx.github('findPullRequests',{base});
 const possible=receipt.prId?candidates:(Array.isArray(candidates)?candidates:[]).filter(isLinked);
 if(possible.length===0)return issue.state==='closed'?
  {...failure('COPILOT_ISSUE_CLOSED','The assigned issue closed without a linked result.'),receipt}:
  pending({status:'assigned'},receipt);
 if(possible.length!==1||!issueId(possible[0].number))return uncertain('The attempt has no unique correlated pull request.',receipt);
 const pr=await ctx.github('getPullRequest',{prId:String(possible[0].number)});
 const verified=isLinked(pr)&&pullReceipt(pr,{repository:repo,base,head:receipt.branch});
 if(!verified||(!pr.merged&&pr.base?.sha!==baseSha)||verified.prId!==String(possible[0].number))
  return uncertain('The linked pull request does not match the frozen base or recorded head.',receipt);
 if(pr.state==='closed'&&!pr.merged)return {...failure('COPILOT_PR_CLOSED','Copilot’s pull request closed without a result.'),receipt};
 // Retain PR identity while the agent changes its draft head. Pin the result head only after review is requested.
 const progress={...receipt,prId:verified.prId,branch:verified.branch,url:verified.url};
 if(record)await ctx.record(progress);
 let checks;
 try{
  checks=safeChecks(await ctx.github('getChecks',{headSha:verified.headSha}),verified.headSha);
 }catch(error){
  if(receipt.headSha && receipt.headSha!==verified.headSha)
   return uncertain('Checks unavailable for the changed pull request head.',progress);
  throw error;
 }
 const data={status:'in_progress',observedHead:verified.headSha,checks};
 const reviewRequested=issue.user?.login&&pr.requested_reviewers?.some(reviewer=>reviewer.login===issue.user.login);
 if(pr.draft||(!reviewRequested&&!pr.merged)||/^\s*\[WIP\]/i.test(pr.title??'')||verified.headSha===baseSha||!(pr.changed_files>0))
  return pending(data,progress);
 const current=await ctx.github('getPullRequest',{prId:verified.prId});
 const checked=pullReceipt(current,{repository:repo,base,head:verified.branch,sha:verified.headSha});
 if(current?.draft||!isLinked(current)||(!current.merged&&current.base?.sha!==baseSha)||checked?.prId!==verified.prId||
  current.state==='closed'&&!current.merged)
  return uncertain('The pull request changed while its checks were read.',progress);
 return success({...data,status:'completed',delivery:await require('../delivery-proof.cjs').observe(ctx,current,baseSha)},receipt.headSha?receipt:{...progress,...verified});
}

async function verify(input,ctx){
 await authorize(ctx,'read');
 const repo=await repository(input,ctx);
 return success({repository:repo.selected,availability:repo.availability});
}
async function findIssue(ctx,operation,receipt){
 const note=marker(ctx,operation);
 if(receipt?.externalId){
  const issue=await ctx.github('getIssue',{externalId:receipt.externalId});
  return matchesIssue(issue,note)&&String(issue.number)===receipt.externalId?issue:null;
 }
 for(let page=1;page<=4;page++){
  const rows=await ctx.github('findIssues',{page});
  if(!Array.isArray(rows))return null;
  const matched=rows.filter(row=>matchesIssue(row,note));
  if(matched.length>1)return null;
  if(matched.length===1)return matched[0];
  if(rows.length<50)break;
 }
 return null;
}
async function start(input,ctx){
 const scope=await executionScope(ctx,'execute',{brief:true});
 const operation=attempt(ctx,scope.approved,true);
 const repo=await repository(input,ctx,scope);
 const reconcile=async receipt=>{
  const issue=await findIssue(ctx,operation,receipt);
  if(issue&&assigned(issue))return observe(ctx,scope,repo.selected,{...operation,receipt},issue);
  return uncertain('The original issue creation or assignment could not be confirmed.',receipt);
 };
 const recovered=await ctx.reconcile(reconcile);
 if(recovered)return recovered;
 if(operation.receipt?.providerOperationId)return reconcile(operation.receipt);
 const note=marker(ctx,operation);
 const receipt={providerOperationId:operation.id};
 const current=await executionScope(ctx,'execute',{brief:true});
 requireValue(current.repositoryId===scope.repositoryId&&current.baseSha===scope.baseSha&&current.base===scope.base&&
  current.approved.githubRepository===scope.approved.githubRepository&&task(current)===task(scope),
  'EXECUTION_SCOPE','Execution authority changed during preflight.');
 await ctx.record(receipt);
 try{
  const issue=await ctx.github('createIssue',{body:{title:scope.work.title,body:task(scope)+'\n\n'+note,
   assignees:[BOT],agent_assignment:{target_repo:repo.selected,base_branch:scope.base,
    custom_instructions:'Link the task issue in the pull request using a closing keyword.'}}});
  if(!matchesIssue(issue,note))return uncertain('The issue creation acknowledgement could not be verified.',receipt);
  receipt.externalId=String(issue.number);
  await ctx.record(receipt);
  if(!assigned(issue))return uncertain('The issue exists and the Copilot assignment is unconfirmed.',receipt);
  return pending({status:'assigned'},receipt);
 }catch{return uncertain('GitHub did not confirm issue creation and assignment.',receipt);}
}
async function get(input,ctx){
 const scope=await executionScope(ctx,'read');
 const operation=attempt(ctx,scope.approved,false);
 const repo=await repository(input,ctx,scope);
 const issue=await findIssue(ctx,operation,operation.receipt);
 if(!issue)return uncertain('The reserved Copilot task issue could not be located.',operation.receipt);
 return observe(ctx,scope,repo.selected,operation,issue);
}

module.exports=adapter({id:'executor.github-copilot',dimension:'executor',label:'GitHub Copilot coding agent',
 edition:'Cloud agent REST issue assignment',transport:'session',fields:[field('repository','Bound GitHub repository (owner/name)')],
 capabilities:{cancelRun:false,resumeRun:false,hosted:true,issueToPullRequest:true}},
 {probe:verify,validateResource:verify,startRun:start,getRun:get,getResult:get});

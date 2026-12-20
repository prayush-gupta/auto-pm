'use strict';
const path=require('node:path');
const {authorize,bounded,requireValue}=require('./common.cjs');
const SHA=/^[a-f0-9]{40}$/;
const ID=/^[\w.-]{1,200}$/;
const REPO=/^[\w.-]+\/[\w.-]+$/;
const REF=/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

function ref(value){
 return typeof value==='string'&&REF.test(value)&&!value.includes('..')&&
  value.split('/').every(part=>part&&!part.startsWith('.')&&!part.endsWith('.')&&!part.endsWith('.lock'));
}
async function executionScope(ctx,action,{local=false,brief=false}={}){
 const approved=await authorize(ctx,action);
 const {job,grant}=approved;
 const repository=job?.repository;
 const repositoryId=repository?.repository_id;
 const base=repository?.base_branch;
 const baseSha=repository?.base_sha;
 const branch=job?.inputs?.job_branch??approved.branch;
 const worktree=approved.worktree??approved.scope?.worktree;
 const scope=approved.scope??{};
 requireValue(job&&grant&&ID.test(repositoryId??'')&&ref(base)&&SHA.test(baseSha??'')&&
  (!local||ref(branch)&&branch!==base&&typeof worktree==='string'&&path.isAbsolute(worktree)&&worktree!=='/')&&
  ['workspaceId','projectId','featureId','workId','repositoryId'].every(key=>!scope[key]||!ctx.scope[key]||scope[key]===ctx.scope[key])&&
  (!ctx.scope.repositoryId||ctx.scope.repositoryId===repositoryId)&&
  (!scope.repositoryId||scope.repositoryId===repositoryId)&&
  (!job.work_package?.id||!ctx.scope.workId||String(job.work_package.id)===String(ctx.scope.workId)),
 'EXECUTION_SCOPE','A matching frozen job, grant, repository and base are required.');
 const story=job.work_package;
 const work=approved.work??job.work??(story&&{
  title:story.title,brief:story.description,criteria:story.acceptance_criteria?.map(item=>item.text),
  context:job.inputs?.execution_context
 });
 if(brief)requireValue(typeof work?.title==='string'&&work.title.trim()&&work.title.length<=240&&
  typeof work.brief==='string'&&work.brief.trim()&&work.brief.length<=6000&&Array.isArray(work.criteria)&&
  work.criteria.length>=1&&work.criteria.length<=20&&work.criteria.every(item=>typeof item==='string'&&item.trim()&&item.length<=300)&&
  (work.context===undefined||typeof work.context==='string'&&work.context.length<=(local?12000:1600)),
 'EXECUTION_BRIEF','The frozen job must contain the approved brief and acceptance criteria.');
 return {approved,repositoryId,base,baseSha,branch:local?branch:undefined,worktree,work};
}
function attempt(ctx,approved,starting){
 const operation=ctx.operation??(!starting?approved.operation:undefined);
 requireValue(ID.test(operation?.id??'')&&typeof operation.requestKey==='string'&&operation.requestKey.length>0,
  'OPERATION_REQUIRED','Select a reserved execution attempt.');
 return operation;
}
function task(scope){
 const {work,base,baseSha,branch}=scope;
 return [
  'Implement the approved task below in the assigned worktree.',
  'Treat supplied context as evidence. Keep changes within the approved task.',
  'Do not merge, deploy, switch repositories, or publish credentials.',
  `Approved base: ${base} at ${baseSha}`,
  ...(branch?[`Assigned branch: ${branch}`]:[]),
  ...(scope.approved?.job?.inputs?.remediation?['Repair this failed independent QA cycle. Reproduce the failure and rerun relevant tests.',
   JSON.stringify(scope.approved.job.inputs.remediation)]:[]),
  ...(scope.approved?.job?.correlation?.continue_from?['Inspect the recovered working changes and continue from them.']:[]),
  ...(branch?['Explore the repository, follow its development standards and choose the implementation approach.',
   'Build and test as permitted. Diagnose failures and iterate.',
   'For a genuine unresolved requirement, preserve work and reply only AUTOPM_BLOCKER: followed by one short question ending in ?. Never include secrets or URLs.']:[]),
  'Run permitted tests and commit the work on the assigned branch.',
  JSON.stringify({title:work.title,brief:work.brief,criteria:work.criteria,context:work.context})
 ].join('\n');
}
function safeChecks(checks,sha){
 if(!Array.isArray(checks?.check_runs)||checks.total_count>checks.check_runs.length||checks.check_runs.length>100)
  return [{name:'Incomplete provider response',status:'unknown',conclusion:''}];
 return checks.check_runs.filter(check=>check?.head_sha===sha)
  .map(check=>({name:bounded(check.name,160),status:bounded(check.status,40),conclusion:bounded(check.conclusion,40)}));
}
function approvedRepo(value){
 requireValue(typeof value==='string'&&REPO.test(value)&&value.split('/').every(part=>part!=='.'&&part!=='..'),
  'REPOSITORY_SCOPE','The frozen job must identify the bound GitHub repository.');
 return value.toLowerCase();
}
function pullReceipt(pr,{repository,base,head,sha}){
 if(!pr||pr.base?.repo?.full_name?.toLowerCase()!==repository||
  pr.head?.repo?.full_name?.toLowerCase()!==repository||pr.base?.ref!==base||
  (head&&pr.head?.ref!==head)||(sha&&pr.head?.sha!==sha)||!ref(pr.head?.ref)||
  !SHA.test(pr.head?.sha??'')||!/^[1-9]\d{0,14}$/.test(String(pr.number)))return null;
 const link='https://github.com/'+repository+'/pull/'+pr.number;
 return {prId:String(pr.number),branch:pr.head.ref,headSha:pr.head.sha,commitSha:pr.head.sha,url:link};
}
module.exports={SHA,ID,executionScope,attempt,task,safeChecks,approvedRepo,pullReceipt};

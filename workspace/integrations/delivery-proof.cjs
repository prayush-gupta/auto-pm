'use strict';
const {SHA,safeChecks}=require('./design-execution/execution.cjs');

// Called only after the adapter binds repository, base branch, PR number and current head.
async function observe(ctx,pr,base){
 const head=pr.head.sha;
 if(!pr.merged)return {conflict:pr.mergeable===false,drift:pr.base.sha!==base};
 const sha=pr.merge_commit_sha;
 const invalid={merged:true,verified:false};
 if(!SHA.test(sha)||!SHA.test(base)||!SHA.test(head)||!Number.isFinite(Date.parse(pr.merged_at)))return invalid;
 const read=async id=>{
  const row=await ctx.github('getCommit',{headSha:id});
  if(row?.sha!==id||!SHA.test(row.commit?.tree?.sha)||!Array.isArray(row.parents))throw Error('Incomplete provider commit');
  return row;
 };
 const approved=await read(head);
 let current=sha===head?approved:await read(sha);
 if(current.commit.tree.sha!==approved.commit.tree.sha)return invalid;
 // A merge commit must join the frozen base and reviewed head. For a linear
 // rewrite follow the first-parent chain back to that same frozen base.
 let linked=false;
 for(let i=0;i<50;i++){
  const parents=current.parents.map(p=>p.sha);
  if(parents.length===2&&i===0&&parents[0]===base&&parents[1]===head){linked=true;break;}
  if(parents.length!==1||!SHA.test(parents[0]))break;
  if(parents[0]===base){linked=true;break;}
  current=await read(parents[0]);
 }
 if(!linked)return invalid;
 const runs=await ctx.github('getChecks',{headSha:sha});
 return {merged:true,verified:true,sha,head,base,prId:String(pr.number),tree:approved.commit.tree.sha,
  at:pr.merged_at,checks:safeChecks(runs,sha)};
}
function ci(checks,required=[]){
 if(!Array.isArray(checks)||!Array.isArray(required))return 'not verifiable';
 if(checks.some(c=>c.status==='completed'&&c.conclusion!=='success'))return 'failed';
 if(!checks.length&&!required.length)return 'not executed';
 if(required.some(name=>checks.filter(c=>c.name===name).length!==1)||
   checks.some(c=>!c.name||c.status!=='completed'||c.conclusion!=='success'))return 'not verifiable';
 return 'passed';
}
function postMerge(checks,required=[]){
 const status=ci(checks,required);
 if(status!=='passed')return status;
 return required.length?'passed':'not verifiable';
}
function confirm(gate,proof,sha,required){
 if(!gate||gate.status!=='approved'||!proof?.verified||!proof.merged||proof.sha!==sha||
    proof.head!==gate.head_sha||proof.prId!==gate.providerPR||!(Date.parse(proof.at)>=Date.parse(gate.at)))
  throw Error('A provider-confirmed merge of the approved PR after Gate 2 is required.');
 const status=postMerge(proof.checks,required);
 return {proof,postMerge:status,action:status==='passed'?null:'Investigate merged revision and open a follow-up correction'};
}
module.exports={observe,ci,confirm,postMerge};

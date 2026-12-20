'use strict';
const {adapter,id,field,check,record,markerText,verifyFields,same,bounded,reject}=require('./common.cjs');
const repository=value=>{
 const parts=String(value||'').split('/');
 if(parts.length!==2||parts.some(part=>!/^[-.\w]+$/.test(part)||part==='.'||part==='..'))reject('REPOSITORY_REQUIRED','Enter the GitHub repository as owner/name.');
 return '/repos/'+parts.map(id).join('/');
};
const number=value=>{
 if(!/^[1-9]\d*$/.test(value||''))reject('INVALID_ID','A GitHub issue or pull request number is required.');
 return String(value);
};
function github(request,repo,operation,input={}){
 const root=repository(repo),issues=root+'/issues',pulls=root+'/pulls';
 switch(operation){
 case 'getRepository':return request('GET',root);
 case 'getPullRequest':return request('GET',pulls+'/'+number(input.prId));
 case 'findPullRequests':return request('GET',pulls,undefined,{head:input.head,base:input.base,state:'all',per_page:50});
 case 'createPullRequest':return request('POST',pulls,{head:input.head,base:input.base,title:input.title,body:input.body,draft:true});
 case 'getCommit':
 case 'getChecks':
  if(!/^[a-f0-9]{40}$/i.test(input.headSha||''))reject('INVALID_HEAD','A GitHub commit SHA is required.');
  if(operation==='getCommit')return request('GET',root+'/commits/'+input.headSha);
  return request('GET',root+'/commits/'+input.headSha+'/check-runs',undefined,{per_page:100});
 case 'getIssue':return request('GET',issues+'/'+number(input.externalId));
 case 'findIssues':return request('GET',issues,undefined,{state:'all',per_page:50,page:input.page||1});
 case 'createIssue':return request('POST',issues,input.body);
 case 'updateIssue':return request('PATCH',issues+'/'+number(input.externalId),input.body);
 case 'addComment':return request('POST',issues+'/'+number(input.externalId)+'/comments',{body:input.content});
 default:reject('INVALID_GITHUB_ACTION','GitHub operation unavailable.');
 }
}
const tracking=adapter({
 id:'tracking.github-issues',label:'GitHub Issues',edition:'GitHub REST',dimension:'tracking',
 extra:[field('repository','Repository (owner/name)',true),field('repositoryId','Registered Runner repository ID'),field('epicLabel','Epic label'),field('storyLabel','Story label'),field('taskLabel','Task label')],
 capabilities:{nativeParents:true,nativeDependencies:true,polling:true,nativeRevision:false},
 client(request,r){
  const call=(operation,input)=>github(request,r.repository,operation,input);
  const path=input=>repository(r.repository)+'/issues/'+number(input.externalId);
  const map=row=>{
   check(!row.pull_request);
   return record(row,row.number,row.updated_at,{nativeId:String(row.id),title:row.title,content:row.body||'',status:row.state,url:row.html_url});
  };
  const get=async input=>map(await call('getIssue',input));
  const list=async input=>(await call('findIssues',input)).filter(row=>!row.pull_request).map(map);
  return {
   probe:async()=>({login:(await request('GET','/user')).login}),
   async validate(){
    const repo=await call('getRepository');
    check(repo.full_name.toLowerCase()===r.repository.toLowerCase()&&repo.has_issues);
    for(const label of new Set([r.epicLabel,r.storyLabel,r.taskLabel].filter(Boolean)))await request('GET',repository(r.repository)+'/labels/'+id(label));
    return {name:repo.full_name,id:String(repo.id)};
   },
   listWork:list,getWork:get,
   async listComments(input){
    await get(input);
    return (await request('GET',path(input)+'/comments',undefined,{per_page:50})).map(row=>record(row,row.id,row.updated_at,{content:row.body,url:row.html_url}));
   },
   hasMarker:(item,marker)=>item.content.includes(marker),
   async findCreated(input,marker){return (await list(input)).find(item=>item.content.includes(marker));},
   async createWork({work},{marker}){
    const label=r[work.kind+'Label'];if(!label)reject('WORK_KIND','Configure a GitHub label for this work kind.');
    return map(await call('createIssue',{body:{title:bounded(work.title,255),body:markerText(work.content,marker),labels:[label]}}));
   },
   updateWork(input){const work=input.work;return call('updateIssue',{...input,body:{
    ...(work.title===undefined?{}:{title:bounded(work.title,255)}),...(work.content===undefined?{}:{body:bounded(work.content)})}});},
   async setRelations(input,{current}){
    if(input.parentId){await get({externalId:input.parentId});await request('POST',path({externalId:input.parentId})+'/sub_issues',{sub_issue_id:Number(current.nativeId)});}
    if(input.dependencyId){const dependency=await get({externalId:input.dependencyId});await request('POST',path(input)+'/dependencies/blocked_by',{issue_id:Number(dependency.nativeId)});}
   },
   addComment(input,{marker}){return call('addComment',{...input,content:markerText(input.content,marker)});},
   transitionWork(input){
    if(!['open','closed'].includes(input.status))reject('INVALID_STATE','Select open or closed.');
    return call('updateIssue',{...input,body:{state:input.status}});
   },
   async verify(operation,item,input){
    if(operation==='updateWork')return verifyFields(item,input.work,['title','content']);
    if(operation==='transitionWork')return same(item.status,input.status);
    if(input.parentId){
     const children=await request('GET',path({externalId:input.parentId})+'/sub_issues',undefined,{per_page:100});
     if(!children.some(row=>same(row.number,item.externalId)))return false;
    }
    if(input.dependencyId){
     const blockers=await request('GET',path(input)+'/dependencies/blocked_by',undefined,{per_page:100});
     if(!blockers.some(row=>same(row.number,input.dependencyId)))return false;
    }
    return true;
   }
  };
 }
});
module.exports={tracking,github};

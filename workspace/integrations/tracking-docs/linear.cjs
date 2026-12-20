'use strict';
const {adapter,field,check,record,markerText,verifyFields,same,bounded,reject}=require('./common.cjs');
const selection='id identifier title description updatedAt url state { id } parent { id } team { id } project { id }';
module.exports=adapter({
 id:'tracking.linear',label:'Linear',edition:'GraphQL',dimension:'tracking',
 extra:[field('team','Team ID',true),field('project','Project ID',true),field('state','Initial state ID'),field('epicLabel','Epic label ID')],
 capabilities:{nativeParents:true,nativeDependencies:true,polling:true,epics:'Issues with an optional Epic label'},
 client(request,r){
  async function query(source,variables,key){
   const result=await request('POST','/graphql',{query:source,variables});
   if(result.errors?.length){
    const code=result.errors[0]?.extensions?.code;
    if(['UNAUTHENTICATED','FORBIDDEN','AUTHENTICATION_ERROR','FORBIDDEN_ERROR'].includes(code))throw Object.assign(Error(),{status:403});
    reject('GRAPHQL_ERROR','Linear rejected the GraphQL operation.');
   }
   if(!result.data?.[key])throw Object.assign(Error(),{status:404});
   return result.data[key];
  }
  async function mutate(name,type,input){
   const result=await query('mutation($input:'+type+'!){'+name+'(input:$input){success '+(name==='issueCreate'?'issue{id}':'')+'}}',{input},name);
   if(!result.success)reject('LINEAR_WRITE_REJECTED','Linear did not accept the change.');
   return result.issue;
  }
  const map=row=>{
   check(row.team?.id===r.team&&row.project?.id===r.project);
   return record(row,row.id,row.updatedAt,{key:row.identifier,title:row.title,content:row.description||'',url:row.url,status:row.state?.id,parentId:row.parent?.id});
  };
  const list=async input=>(await query('query($filter:IssueFilter!,$after:String){issues(filter:$filter,first:50,after:$after){nodes{'+selection+'}}}',
   {filter:{team:{id:{eq:r.team}},project:{id:{eq:r.project}}},after:input.cursor},'issues')).nodes.map(map);
  const get=async input=>map(await query('query($id:String!){issue(id:$id){'+selection+'}}',{id:input.externalId},'issue'));
  async function update(issueId,input){
   const data=await query('mutation($id:String!,$input:IssueUpdateInput!){issueUpdate(id:$id,input:$input){success}}',{id:issueId,input},'issueUpdate');
   if(!data.success)reject('LINEAR_WRITE_REJECTED','Linear did not accept the issue update.');
  }
  const listComments=async input=>{
   await get(input);
   const issue=await query('query($id:String!){issue(id:$id){comments(first:50){nodes{id updatedAt body url}}}}',{id:input.externalId},'issue');
   return issue.comments.nodes.map(row=>record(row,row.id,row.updatedAt,{content:row.body,url:row.url}));
  };
  async function state(stateId){
   const value=await query('query($id:String!){workflowState(id:$id){id name team{id}}}',{id:stateId},'workflowState');
   check(value.team?.id===r.team);return value;
  }
  return {
   probe:()=>query('query{viewer{id}}',{},'viewer'),
   async validate(){
    const project=await query('query($id:String!){project(id:$id){id name teams(first:50){nodes{id}}}}',{id:r.project},'project');
    check(project.id===r.project&&project.teams.nodes.some(t=>t.id===r.team));
    if(r.state)await state(r.state);
    return {name:project.name};
   },
   listWork:list,getWork:get,listComments,
   hasMarker:(item,marker)=>item.content.includes(marker),
   async findCreated(input,marker){return (await list(input)).find(item=>item.content.includes(marker));},
   async createWork({work},{marker}){
    if(!['epic','story','task'].includes(work.kind))reject('WORK_KIND','The Linear work kind is invalid.');
    const row=await mutate('issueCreate','IssueCreateInput',{teamId:r.team,projectId:r.project,title:bounded(work.title,255),
     description:markerText(work.content,marker),...(r.state?{stateId:r.state}:{}),...(work.kind==='epic'&&r.epicLabel?{labelIds:[r.epicLabel]}:{})});
    return {externalId:row.id};
   },
   updateWork(input){const work=input.work;return update(input.externalId,{
    ...(work.title===undefined?{}:{title:bounded(work.title,255)}),...(work.content===undefined?{}:{description:bounded(work.content)})});},
   async setRelations(input){
    if(input.parentId){await get({externalId:input.parentId});await update(input.externalId,{parentId:input.parentId});}
    if(input.dependencyId){
     await get({externalId:input.dependencyId});
     await mutate('issueRelationCreate','IssueRelationCreateInput',{issueId:input.dependencyId,relatedIssueId:input.externalId,type:'blocks'});
    }
   },
   addComment(input,{marker}){return mutate('commentCreate','CommentCreateInput',{issueId:input.externalId,body:markerText(input.content,marker)});},
   async transitionWork(input){await state(input.status);return update(input.externalId,{stateId:input.status});},
   async verify(operation,item,input){
    if(operation==='updateWork')return verifyFields(item,input.work,['title','content']);
    if(operation==='transitionWork')return same(item.status,input.status);
    if(input.parentId&&!same(item.parentId,input.parentId))return false;
    if(!input.dependencyId)return true;
    const row=await query('query($id:String!){issue(id:$id){inverseRelations(first:50){nodes{type issue{id}}}}}',{id:item.externalId},'issue');
    return row.inverseRelations.nodes.some(rel=>rel.type==='blocks'&&same(rel.issue?.id,input.dependencyId));
   }
  };
 }
});

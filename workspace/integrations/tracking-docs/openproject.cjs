'use strict';
const {adapter,id,field,check,record,markerText,verifyFields,same,bounded,reject}=require('./common.cjs');
module.exports=adapter({
 id:'tracking.openproject',label:'OpenProject',edition:'API v3',dimension:'tracking',
 extra:[field('epicType','Epic type ID'),field('storyType','Story type ID'),field('taskType','Task type ID')],
 capabilities:{nativeParents:true,nativeDependencies:true,polling:true,nativeRevision:true},
 client(request,r,ctx){
  const path='/api/v3/work_packages';
  const workPath=input=>path+'/'+id(input.externalId);
  const link=(kind,key)=>'/api/v3/'+kind+'/'+id(key);
  const map=row=>{
   check(row._links?.project?.href===link('projects',r.project));
   return record(row,row.id,row.lockVersion,{title:row.subject,content:row.description?.raw||'',status:row._links.status?.href?.split('/').at(-1),parentId:row._links.parent?.href?.split('/').at(-1)});
  };
  const filters=JSON.stringify([{project:{operator:'=',values:[r.project]}}]);
  const list=async input=>(await request('GET',path,undefined,{filters,pageSize:50,offset:input.page||1}))._embedded.elements.map(map);
  const get=async input=>map(await request('GET',workPath(input)));
  const listComments=async input=>{
   await get(input);
   return (await request('GET',workPath(input)+'/activities'))._embedded.elements
    .filter(row=>row.comment?.raw).map(row=>record(row,row.id,row.updatedAt||row.createdAt,{content:row.comment.raw}));
  };
  const payload=(work,content)=>({...(work.title===undefined?{}:{subject:bounded(work.title,255)}),
   ...(content===undefined?{}:{description:{format:'markdown',raw:bounded(content)}})});
  return {
   probe:async()=>{
    if(ctx.configurationCheck&&ctx.connection?.config?.projectResources){
     const account=await request('GET','/api/v3/users/me');
     check(Number.isSafeInteger(account?.id)&&account.id>0);
     return {reachable:true};
    }
    return {version:(await request('GET','/api/v3')).coreVersion};
   },
   validate:async()=>{const project=await request('GET',link('projects',r.project));check(same(project.id,r.project));return {name:project.name};},
   listWork:list,getWork:get,listComments,
   hasMarker:(item,marker)=>item.content.includes(marker),
   async findCreated(input,marker){return (await list(input)).find(item=>item.content.includes(marker));},
   async createWork({work},{marker}){
    const type=r[work.kind+'Type'];if(!type)reject('WORK_KIND','Configure an OpenProject type for this work kind.');
    const row=await request('POST',link('projects',r.project)+'/work_packages',{
     ...payload(work,markerText(work.content,marker)),_links:{type:{href:link('types',type)}}});
    return {externalId:String(row.id)};
   },
   updateWork(input,{current}){return request('PATCH',workPath(input),{...payload(input.work,input.work.content),lockVersion:Number(current.revision)});},
   async setRelations(input,{current}){
    if(input.parentId){await get({externalId:input.parentId});await request('PATCH',workPath(input),{lockVersion:Number(current.revision),_links:{parent:{href:link('work_packages',input.parentId)}}});}
    if(input.dependencyId){
     await get({externalId:input.dependencyId});
     await request('POST',workPath({externalId:input.dependencyId})+'/relations',{type:'blocks',_links:{to:{href:workPath(input)}}});
    }
   },
   addComment(input,{marker}){return request('POST',workPath(input)+'/activities',{comment:{raw:markerText(input.content,marker)}});},
   transitionWork(input,{current}){return request('PATCH',workPath(input),{lockVersion:Number(current.revision),_links:{status:{href:link('statuses',input.status)}}});},
   async verify(operation,item,input){
    if(operation==='updateWork')return verifyFields(item,input.work,['title','content']);
    if(operation==='transitionWork')return same(item.status,input.status);
    if(input.parentId&&!same(item.parentId,input.parentId))return false;
    if(!input.dependencyId)return true;
    const paths=await request('GET',workPath(input)+'/relations');
    const from=workPath({externalId:input.dependencyId}),to=workPath(input);
    return paths._embedded.elements.some(row=>row.type==='blocks'&&row._links?.from?.href===from&&row._links?.to?.href===to);
   }
  };
 }
});

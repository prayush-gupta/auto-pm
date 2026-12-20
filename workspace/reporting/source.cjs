'use strict';
const {id,normalize}=require('./metrics.cjs');
// Deliberately only GET; never return the writable tracker client to routes or models.
function reader(signal,scope={}){
 const request=require('../iam/context.cjs').storage.getStore()?.request;
 const tracker=request?.nativeReportingTracker;
 if(request?.operation==='reporting.use'&&scope.featureId&&request.scope?.projectId===scope.featureId&&Number.isSafeInteger(tracker)&&tracker>0){
  const root=process.env.OPENPROJECT_ADOPTION_URL||process.env.OPENPROJECT_URL;
  const token=process.env.OPENPROJECT_ADOPTION_TOKEN;
  if(!root||!token)throw Error('Native reporting credentials unavailable');
  const owned=new Set();
  return async path=>{
   const url=new URL(path,root),route=url.pathname;
   const packages='/api/v3/projects/'+tracker+'/work_packages';
   const relation=route.match(/^\/api\/v3\/work_packages\/(\d+)\/relations$/);
   if(url.origin!==new URL(root).origin||!(route===packages||route==='/api/v3/projects/'+tracker+'/types'||route==='/api/v3/statuses'||route==='/api/v3/relations'||(relation&&owned.has(Number(relation[1])))))throw Error('Tracker read outside feature scope');
   // OpenProject redirects the work-package relation link to this filtered
   // endpoint. Derive the filter from the verified parent instead of following links.
   if(relation){
    url.pathname='/api/v3/relations';
    url.searchParams.set('filters',JSON.stringify([{involved:{operator:'=',values:[relation[1]]}}]));
   }else if(route==='/api/v3/relations'){
    const filters=JSON.parse(url.searchParams.get('filters')||'[]');
    const involved=filters[0]?.involved;
    if(filters.length!==1||involved?.operator!=='='||involved?.values?.length!==1||!owned.has(Number(involved.values[0])))throw Error('Tracker relation outside feature scope');
   }
   const response=await require('../tracker-transport.cjs').request(root,token,'GET',url.pathname+url.search,undefined,{signal,redirects:0});
   if(!response.ok)throw Error('OpenProject reporting read failed ('+response.status+')');
   const page=await response.json();
   if(route===packages)for(const item of page._embedded?.elements||[]){
    if(id(item,'project')!==tracker)throw Error('Tracker project mismatch');
    owned.add(item.id);
   }
   return page;
  };
 }
 const call=require('../project-tracker.cjs').client({...scope,signal});
 return path=>call('GET',path);
}

async function pages(read,path,{project}={}){
 const seen=new Set(),rows=new Map();let next=path,total;
 while(next){
  if(seen.has(next))throw Error('Tracker pagination cycle');seen.add(next);
  const page=await read(next),items=page._embedded?.elements;
  if(!Array.isArray(items))throw Error('Tracker collection missing');
  if(page.total!==undefined){if(total!==undefined&&total!==page.total)throw Error('Tracker population changed during sync');total=page.total;}
  for(const row of items){if(!Number.isSafeInteger(row.id)||row.id<1||(project&&id(row,'project')!==project))throw Error('Tracker project mismatch');if(rows.has(row.id)&&JSON.stringify(rows.get(row.id))!==JSON.stringify(row))throw Error('Tracker row changed during sync');rows.set(row.id,row);}
  const href=page._links?.nextByOffset?.href;
  if(href){const url=new URL(href,'http://tracker');if(!url.pathname.startsWith('/api/v3/'))throw Error('Invalid tracker pagination path');next=url.pathname+url.search;}else next=null;
  if(next&&!items.length)throw Error('Empty tracker page has a successor');
 }
 if(total!==undefined&&rows.size!==total)throw Error('Incomplete tracker population');return [...rows.values()];
}
async function collect(project,policy={},read=reader(undefined,{projectId:project})){
 if(!Number.isSafeInteger(project)||project<1)throw Error('Bind an OpenProject project first');
 const [types,statuses,rows]=await Promise.all([pages(read,`/api/v3/projects/${project}/types`),pages(read,'/api/v3/statuses'),pages(read,`/api/v3/projects/${project}/work_packages?pageSize=100&filters=%5B%5D&includeSubprojects=false&sortBy=%5B%5B%22id%22%2C%22asc%22%5D%5D`,{project})]);
 const data=normalize(rows,{types,statuses,policy});
 const ids=new Set(rows.map(r=>r.id)),byId=new Map(data.map(r=>[r.id,r]));
 // Native read-only relation links preserve tracker direction/type/lag. Fetch in
 // bounded batches; no cross-project subjects, IDs or bindings enter the cache.
 for(let offset=0;offset<rows.length;offset+=4)await Promise.all(rows.slice(offset,offset+4).map(async row=>{
  const target=byId.get(row.id),href=row._links?.relations?.href;
  target.dependencies=[];
  if(!href)return;
  const url=new URL(href,'http://tracker');
  const relations=await pages(read,url.pathname+url.search);
  target.dependencies=relations.map(r=>({from:id(r,'from'),to:id(r,'to'),type:r.type,lag:r.delay??null})).filter(r=>ids.has(r.from)&&ids.has(r.to));
 }));
 const customFields=[...new Set(rows.flatMap(r=>Object.keys(r).filter(k=>/^customField\d+$/.test(k))))];
 return {rows:data,mapping:{types,statuses,policy,customFields,warnings:types.some(t=>t.name.toLowerCase()==='task')||policy.taskTypeIds?.length?[]:['Task type mapping is unavailable; completion remains unavailable until mapped'],cancellation:'Only explicitly configured excludedStatusIds are excluded',risk:policy.riskField||(policy.riskTypeId?'Mapped Risk type '+policy.riskTypeId:'unavailable')},readAt:new Date().toISOString()};
}
module.exports={reader,pages,collect};

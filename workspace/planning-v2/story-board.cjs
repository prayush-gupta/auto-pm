'use strict';
const name='Story Delivery';
const filter=(field,id)=>({_links:{filter:{href:'/api/v3/queries/filters/'+field},operator:{href:'/api/v3/queries/operators/%3D'},values:[{href:'/api/v3/'+(field==='type'?'types':'statuses')+'/'+id}]}});
async function ensure(call,projectId,{storyType,statuses}){
 const {collection}=require('./publication.cjs');
 const project=await call('GET','/api/v3/projects/'+projectId);
 if(project.id!==projectId||!project.identifier)throw Error('Story Delivery board destination could not be verified');
 const scope='/projects/'+project.identifier+'/boards';
 const boards=await collection(call,'/api/v3/grids?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{scope:{operator:'=',values:[scope]}}])));
 const matches=boards.filter(board=>board.name===name&&board._links?.scope?.href===scope);
 if(matches.length>1)throw Error('Multiple Story Delivery boards exist; reconcile them before retrying publication');
 const valid=board=>board.name===name&&board._links?.scope?.href===scope&&board.options?.type==='action'&&board.options.attribute==='status'&&board.options.filters?.some(f=>f.type?.operator==='='&&f.type.values.length===1&&String(f.type.values[0])===String(storyType))&&board.widgets?.length>0;
 const existing=matches[0],clarified=statuses.find(s=>s.name==='Clarified');
 const required=statuses.filter(s=>s===clarified||s.name==='Failed');
 const missing=required.filter(s=>!existing?.widgets?.some(w=>w.options?.filters?.some(f=>f.status?.values?.includes(String(s.id)))));
 if(existing){
  if(!valid(existing))throw Error('Existing Story Delivery board must be a status board filtered to User Story; existing board preserved');
  if(!missing.length)return {id:existing.id,path:scope+'/'+existing.id};
 }
 // Keep Clarified immediately after Needs Clarification, regardless of catalogue order.
 const ordered=statuses.filter(s=>s!==clarified);
 if(clarified){const index=ordered.findIndex(s=>s.name.toLowerCase()==='needs clarification');ordered.splice(index<0?ordered.length:index+1,0,clarified);}
 const queries=await collection(call,'/api/v3/queries?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{project:{operator:'=',values:[String(projectId)]}}])));
 const widgets=[];
 for(const [index,status] of (existing?missing:ordered).entries()){
  const queryName='Auto-PM Story Delivery: '+status.id;
  const found=queries.filter(query=>query.name===queryName&&query._links?.project?.href==='/api/v3/projects/'+projectId);
  if(found.length>1)throw Error('Duplicate Story Delivery column queries require reconciliation');
  let query=found[0];
  if(!query){query=await call('POST','/api/v3/queries',{name:queryName,public:true,showHierarchies:false,includeSubprojects:false,filters:[filter('status',status.id),filter('type',storyType)],_links:{project:{href:'/api/v3/projects/'+projectId},sortBy:[{href:'/api/v3/queries/sort_bys/id-asc'}]}});queries.push(query);}
  const actual=await call('GET','/api/v3/queries/'+query.id);
  const contains=(field,href)=>actual.filters?.some(f=>f._links?.filter?.href==='/api/v3/queries/filters/'+field&&f._links.operator?.href==='/api/v3/queries/operators/%3D'&&f._links.values?.length===1&&f._links.values[0].href===href);
  if(actual._links?.project?.href!=='/api/v3/projects/'+projectId||actual.includeSubprojects!==false||!contains('status','/api/v3/statuses/'+status.id)||!contains('type','/api/v3/types/'+storyType))throw Error('Story Delivery column changed externally; existing query preserved');
  widgets.push({identifier:'work_package_query',startRow:1,endRow:2,startColumn:index+1,endColumn:index+2,options:{queryId:String(query.id),filters:[{status:{operator:'=',values:[String(status.id)]}}]}});
 }
 if(!widgets.length)throw Error('Configure story statuses before creating the Story Delivery board');
 if(existing){
  const blocked=statuses.find(s=>s.name.toLowerCase()==='needs clarification'),groomed=statuses.find(s=>s.name==='Groomed');
  const column=statusId=>existing.widgets.find(w=>w.options?.filters?.some(f=>f.status?.values?.includes(String(statusId))));
  const position=column(blocked?.id)?.endColumn??column(groomed?.id)?.startColumn??existing.columnCount+1;
  const count=widgets.length;
  const retained=existing.widgets.map(({id,identifier,startRow,endRow,startColumn,endColumn,options})=>({id,identifier,startRow,endRow,startColumn:startColumn>=position?startColumn+count:startColumn,endColumn:endColumn>position?endColumn+count:endColumn,options}));
  const added=widgets.map((widget,index)=>({...widget,startColumn:position+index,endColumn:position+index+1}));
  const expectedCount=existing.widgets.length+count;
  await call('PATCH','/api/v3/grids/'+existing.id,{columnCount:existing.columnCount+count,widgets:[...retained,...added]});
  const verified=await call('GET','/api/v3/grids/'+existing.id);
  if(!valid(verified)||verified.widgets.length!==expectedCount||added.some(widget=>!verified.widgets.some(w=>w.startColumn===widget.startColumn&&w.options?.queryId===widget.options.queryId)))throw Error('Story board column update did not verify');
  return {id:verified.id,path:scope+'/'+verified.id};
 }
 const created=await call('POST','/api/v3/grids',{name,rowCount:1,columnCount:widgets.length,options:{type:'action',attribute:'status',filters:[{type:{operator:'=',values:[String(storyType)]}}]},widgets,_links:{scope:{href:scope}}});
 const verified=await call('GET','/api/v3/grids/'+created.id);
 if(!valid(verified)||verified.widgets.length!==widgets.length)throw Error('Story Delivery board creation did not verify; retry publication to recover existing work');
 return {id:verified.id,path:scope+'/'+verified.id};
}
module.exports={ensure};

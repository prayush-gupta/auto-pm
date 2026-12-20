'use strict';
const {adapter,field,check,record,markerText,same,bounded}=require('./common.cjs');
const {listCollectionDocuments,matchesRendition}=require('../../planning-outline.cjs');
module.exports=adapter({
 id:'docs.outline',label:'Outline',edition:'Outline API',dimension:'docs',
 extra:[field('collection','Collection ID',true),field('root','Parent document ID')],
 capabilities:{contentFormat:'Markdown',nativeRevision:false},
 client(request,r){
  async function call(operation,body){
   const result=await request('POST','/api/'+operation,body);
   return operation.endsWith('.list')?result:result.data;
  }
  const map=row=>{
   check(row.collectionId===r.collection&&!row.archivedAt&&!row.deletedAt);
   return record(row,row.id,row.updatedAt,{title:row.title,content:row.text||'',url:row.url,parentId:row.parentDocumentId||null});
  };
  const get=async input=>{
   const item=map(await call('documents.info',{id:input.externalId}));
   check(same(item.externalId,r.root)||same(item.parentId,r.root||null));
   return item;
  };
  const list=async input=>(await call('documents.list',{collectionId:r.collection,offset:input.offset||0,limit:50})).data
   .filter(row=>same(row.parentDocumentId||null,r.root||null)).map(map);
  return {
   probe:async()=>({id:(await call('auth.info',{})).user?.id}),
   async validate(){
    const collection=await call('collections.info',{id:r.collection});check(collection.id===r.collection);
    if(r.root)await get({externalId:r.root});return {name:collection.name};
   },
   listDocuments:list,getDocument:get,
   hasMarker:(item,marker)=>item.content.split('\n').includes(marker),
   async findCreated(input,marker){
    const matches=[];
    for(const row of await listCollectionDocuments(call,r.collection)){
     if(row.title===input.title&&same(row.parentDocumentId||null,r.root||null)){
      const item=await get({externalId:row.id});
      if(item.content.split('\n').includes(marker))matches.push(item);
     }
    }
    check(matches.length<=1);return matches[0];
   },
   async createDocument(input,{marker}){
    const row=await call('documents.create',{collectionId:r.collection,parentDocumentId:r.root||undefined,title:bounded(input.title,255),
     publish:true,text:markerText(input.content,marker)});
    return {externalId:row.id};
   },
   updateDocument(input){
    return call('documents.update',{id:input.externalId,append:false,text:bounded(input.content),...(input.title===undefined?{}:{title:bounded(input.title,255)})});
   },
   verify(operation,item,input){return matchesRendition(item.content,input.content)&&(input.title===undefined||item.title===input.title);}
  };
 }
});

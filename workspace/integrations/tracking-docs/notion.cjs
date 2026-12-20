'use strict';
const {createHash}=require('node:crypto');
const {adapter,id,field,check,record,markerText,same,bounded,reject}=require('./common.cjs');
const normalized=value=>String(value||'').replace(/-/g,'').toLowerCase();
const samePage=(a,b)=>normalized(a)===normalized(b);
const titleProperty=title=>({title:{type:'title',title:[{type:'text',text:{content:bounded(title,255)}}]}});
module.exports=adapter({
 id:'docs.notion',label:'Notion',edition:'API 2025-09-03',dimension:'docs',
 extra:[field('root','Root page ID',true)],
 capabilities:{contentFormat:'Notion Markdown',nativeRevision:false,truncationReported:true},
 client(request,r){
  const pages='/v1/pages';
  const path=input=>pages+'/'+id(input.externalId);
  async function get(input){
   const row=await request('GET',path(input));
   check(!row.archived&&!row.in_trash&&(samePage(row.id,r.root)||samePage(row.parent?.page_id,r.root)));
   const md=await request('GET',path(input)+'/markdown');
   const source=md.markdown||'';
   const title=Object.values(row.properties||{}).find(prop=>prop.type==='title')?.title?.map(t=>t.plain_text||t.text?.content).join('');
   return record(row,row.id,row.last_edited_time+':'+createHash('sha256').update(source).digest('hex'),
    {title,parentId:row.parent?.page_id,url:row.url,content:source.slice(0,64000),partial:Boolean(md.truncated||md.unknown_block_ids?.length||source.length>64000)});
  }
  async function list(input){
   const data=await request('GET','/v1/blocks/'+id(r.root)+'/children',undefined,{page_size:50,start_cursor:input.cursor});
   const result=[];
   for(const child of data.results)if(child.type==='child_page')result.push(await get({externalId:child.id}));
   return result;
  }
  return {
   probe:async()=>({id:(await request('GET','/v1/users/me')).id}),
   async validate(){const page=await get({externalId:r.root});return {name:page.title,partial:page.partial};},
   listDocuments:list,getDocument:get,
   hasMarker:(item,marker)=>item.content.split('\n').includes(marker),
   async findCreated(input,marker){return (await list(input)).find(item=>item.content.split('\n').includes(marker));},
   async createDocument(input,{marker}){
    const row=await request('POST',pages,{parent:{type:'page_id',page_id:r.root},properties:titleProperty(input.title),markdown:markerText(input.content,marker)});
    return {externalId:row.id};
   },
   async updateDocument(input,{current}){
    if(current.partial||samePage(current.externalId,r.root)||/<unknown\b|<child_page\b/i.test(current.content))
     reject('UNMANAGED_CONTENT','This Notion page contains truncated or unmanaged content.');
    await request('PATCH',path(input)+'/markdown',{type:'replace_content',replace_content:{new_str:bounded(input.content)}});
    if(input.title!==undefined&&!same(input.title,current.title))await request('PATCH',path(input),{properties:titleProperty(input.title)});
   },
   verify(operation,item,input){
    return !item.partial&&item.content.trimEnd()===input.content.trimEnd()&&(input.title===undefined||item.title===input.title);
   }
  };
 }
});

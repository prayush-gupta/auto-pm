'use strict';
const {adapter,id,field,check,record,markerText,same,bounded,reject}=require('./common.cjs');
const escape=value=>value.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const decode=value=>value.replace(/&(amp|lt|gt);/g,(_,key)=>({amp:'&',lt:'<',gt:'>'}[key]));
const storage=text=>'<pre>'+escape(bounded(text))+'</pre>';
function readStorage(value=''){
 const text=/^<pre>([^<]*)<\/pre>$/.exec(value);
 return text?{content:decode(text[1])}:{content:bounded(value.slice(0,16000)),partial:true,format:'storage'};
}
function confluence(cloud){
 return adapter({
  id:'docs.confluence-'+(cloud?'cloud':'datacenter'),label:cloud?'Confluence Cloud':'Confluence Data Center',
  edition:cloud?'REST v2':'Data Center 9.2 REST (PAT)',dimension:'docs',
  extra:[...(cloud?[field('account','Atlassian account email',true)]:[]),field('space',cloud?'Space ID':'Space key',true),field('root','Parent page ID',true)],
  capabilities:{contentFormat:'Plain Markdown source in a managed storage pre block',nativeRevision:true},
  client(request,r,ctx){
   const root=cloud?'/wiki/api/v2':'/rest/api';
   const pages=root+(cloud?'/pages':'/content');
   const pagePath=input=>pages+'/'+id(input.externalId);
   const query=cloud?{'body-format':'storage'}:{expand:'space,ancestors,version,body.storage'};
   const map=(row,rootRead=false)=>{
    const parent=cloud?row.parentId:row.ancestors?.at(-1)?.id;
    check(same(cloud?row.spaceId:row.space?.key,r.space)&&(rootRead||same(parent,r.root))&&(!row.status||row.status==='current'));
    const href=row._links?.webui;
    const base=new URL(ctx.connection.baseUrl);
    const url=href?new URL((cloud?'/wiki':base.pathname.replace(/\/$/,''))+href,base).href:undefined;
    const value=row.body?.storage?.value;
    return record(row,row.id,row.version?.number,{title:row.title,parentId:parent?String(parent):null,url,...readStorage(value)});
   };
   const get=async input=>map(await request('GET',pagePath(input),undefined,query),same(input.externalId,r.root));
   const list=async input=>{
    const path=cloud?pages+'/'+id(r.root)+'/direct-children':pages+'/'+id(r.root)+'/child/page';
    const body=await request('GET',path,undefined,{...query,limit:50,...(cloud?{cursor:input.cursor}:{start:input.offset||0})});
    const results=[];
    for(const row of body.results)if(!row.type||row.type==='page')results.push(await get({externalId:String(row.id)}));
    return results;
   };
   const bodyFor=text=>cloud?{representation:'storage',value:storage(text)}:{storage:{representation:'storage',value:storage(text)}};
   return {
    probe:async()=>({reachable:Boolean(await request('GET',root+(cloud?'/spaces':'/space'),undefined,{limit:1}))}),
    async validate(){const page=await get({externalId:r.root});return {name:page.title};},
    listDocuments:list,getDocument:get,
    hasMarker:(item,marker)=>!item.partial&&item.content.split('\n').includes(marker),
    async findCreated(input,marker){return (await list(input)).find(item=>!item.partial&&item.content.split('\n').includes(marker));},
    async createDocument(input,{marker}){
     await get({externalId:r.root});
     const row=await request('POST',pages,{title:bounded(input.title,255),body:bodyFor(markerText(input.content,marker)),
      ...(cloud?{spaceId:r.space,parentId:r.root,status:'current'}:{type:'page',space:{key:r.space},ancestors:[{id:r.root}]})});
     return {externalId:String(row.id)};
    },
    updateDocument(input,{current}){
     if(current.partial||same(current.externalId,r.root))reject('UNMANAGED_CONTENT','Only managed child pages in the supported storage format can be updated.');
     return request('PUT',pagePath(input),{id:current.externalId,title:input.title===undefined?current.title:bounded(input.title,255),body:bodyFor(input.content),
      version:{number:Number(current.revision)+1},...(cloud?{status:'current'}:{type:'page'})});
    },
    verify(operation,item,input){return !item.partial&&item.content===input.content&&(input.title===undefined||item.title===input.title);}
   };
  }
 });
}
module.exports=[confluence(true),confluence(false)];

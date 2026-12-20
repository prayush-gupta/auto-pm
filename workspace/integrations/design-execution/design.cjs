'use strict';
const {createPenpotAdapter,PENPOT_VERSION}=require('../../design-references/penpot.cjs');
const {UUID,DesignReferenceError,verifyBundle}=require('../../design-references/bundle.cjs');
const {adapter,authorize,binding,bounded,digest,field,requireValue,success,url}=require('./common.cjs');

function selected(input,ctx,key,pattern){
 const value=binding(input,ctx)[key];
 requireValue(typeof value==='string'&&pattern.test(value),'INVALID_RESOURCE','Configure the selected '+key+'.');
 return value;
}
function only(input,id){
 requireValue(!input.externalId||input.externalId===id,'RESOURCE_SCOPE','The reference must match the selected resource.');
}
function evidence(data,input){
 requireValue(input.expectedRevision===undefined||input.expectedRevision===data.revision,
  'REFERENCE_STALE','The selected reference does not match the expected revision.');
 return success(data,{externalId:data.id,revision:data.revision,url:data.url});
}
function design(id,label,edition,transport,fields,read,probe=read){
 return adapter({id:'design.'+id,dimension:'design',label,edition,transport,fields,
  capabilities:{readOnly:true,selectedResource:true}},
 {probe:(input,ctx)=>probe(input,ctx,false),validateResource:(input,ctx)=>read(input,ctx,false),
  getReference:(input,ctx)=>read(input,ctx,false),getSnapshot:(input,ctx)=>read(input,ctx,true)});
}
function referenceUrl(value){
 const parsed=url(value);
 requireValue(parsed.protocol==='https:'||['localhost','127.0.0.1','[::1]'].includes(parsed.hostname),
  'INVALID_URL','Use HTTPS or a local reference URL.');
 return parsed;
}

function styling(node){
 const typography={};
 for(const key of ['fontFamily','fontSize','fontWeight','lineHeightPx','letterSpacing']){
  const value=node.style?.[key];
  if(Number.isFinite(value)||key==='fontFamily'&&typeof value==='string')typography[key]=typeof value==='string'?bounded(value,100):value;
 }
 const colors=(Array.isArray(node.fills)?node.fills:[]).filter(f=>f.type==='SOLID'&&f.visible!==false&&
  ['r','g','b'].every(k=>Number.isFinite(f.color?.[k])&&f.color[k]>=0&&f.color[k]<=1)).slice(0,8)
  .map(f=>'#'+['r','g','b'].map(k=>Math.round(f.color[k]*255).toString(16).padStart(2,'0')).join(''));
 return {...(node.componentId?{componentId:bounded(node.componentId,100)}:{}),
  ...(colors.length?{colors}:{}),...(Object.keys(typography).length?{typography}:{})};
}
const figma=design('figma','Figma','REST v1','http',[
 field('baseUrl','Figma API origin (https://api.figma.com/)','url'),field('token','Read-only Figma personal access token','password'),
 field('fileKey','File key'),field('nodeId','Node ID (for example 1:2)')
],async(input,ctx,snapshot)=>{
 const file=selected(input,ctx,'fileKey',/^[A-Za-z0-9]{8,128}$/);
 const id=selected(input,ctx,'nodeId',/^\d{1,15}:\d{1,15}$/);
 only(input,id);
 // Pin the credential destination even when Manager metadata supplies an override.
 requireValue((ctx.connection.baseUrl??'https://api.figma.com/')==='https://api.figma.com/',
  'INVALID_URL','Use https://api.figma.com/ as the Figma API origin.');
 await authorize(ctx,'read');
 const body=await ctx.request({method:'GET',path:'/v1/files/'+file+'/nodes',
  query:{ids:id,depth:2,version:input.expectedRevision}});
 const node=body?.nodes?.[id]?.document;
 requireValue(node?.id===id&&typeof node.type==='string'&&typeof body.version==='string'&&
  /^[\w.-]{1,128}$/.test(body.version),'FIGMA_NODE_UNAVAILABLE','Figma did not return the selected node and file version.');
 const link=new URL('https://www.figma.com/design/'+file);
 link.searchParams.set('node-id',id);
 const revision=body.version;
 const data={id,fileKey:file,revision,url:link.href,mode:'live-read',freshness:{sourceUpdatedAt:bounded(body.lastModified,50)},
  coverage:{structure:'selected-node-and-immediate-children',image:'none'},
  node:{id,type:bounded(node.type,80),name:bounded(node.name,160),...styling(node),children:(node.children??[]).slice(0,25)
   .map(child=>({id:bounded(child.id,100),type:bounded(child.type,80),name:bounded(child.name,160),...styling(child)})),
  childrenTruncated:(node.children?.length??0)>25}};
 evidence(data,input);
 if(snapshot){
  const rendered=await ctx.request({method:'GET',path:'/v1/images/'+file,query:{ids:id,version:revision,format:'png',scale:1}});
  if(rendered?.images?.[id]){
   const image=url(rendered.images[id]);
   requireValue(image.protocol==='https:'&&image.href.length<=2000,'FIGMA_EXPORT_INVALID','Figma returned an invalid image reference.');
   data.image={url:image.href,temporary:true,mediaType:'image/png'};
   data.coverage.image='version-pinned-export-reference';
  }else data.coverage.image='unavailable';
 }
 return evidence(data,input);
});

const storybook=design('storybook','Storybook','Static index v5','http',[
 field('baseUrl','Published Storybook root','url'),field('storyId','Story ID')
],async(input,ctx)=>{
 const id=selected(input,ctx,'storyId',/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/);
 only(input,id);
 const root=referenceUrl(ctx.connection.baseUrl);
 requireValue(!root.search&&!root.hash,'INVALID_URL','Select the published Storybook root.');
 if(!root.pathname.endsWith('/'))root.pathname+='/';
 await authorize(ctx,'read');
 const index=await ctx.request({method:'GET',path:'/index.json'});
 requireValue(index?.v===5&&index.entries&&typeof index.entries==='object','STORYBOOK_INDEX_UNSUPPORTED',
  'The published Storybook must expose a supported index.json v5.');
 const story=Object.hasOwn(index.entries,id)?index.entries[id]:undefined;
 requireValue(story?.id===id&&story.type==='story'&&typeof story.title==='string'&&typeof story.name==='string',
  'STORYBOOK_STORY_MISSING','The selected story was not found in the published index.');
 const revision=digest(JSON.stringify(index));
 const link=new URL('index.html',root);link.searchParams.set('path','/story/'+id);
 const preview=new URL('iframe.html',root);preview.searchParams.set('id',id);preview.searchParams.set('viewMode','story');
 return evidence({id,revision,url:link.href,previewUrl:preview.href,mode:'live-read',freshness:{checkedAt:new Date().toISOString()},
  coverage:{indexVersion:5,buildIdentity:'published-index-sha256',preview:'link-only'},
  component:bounded(story.title,250),story:bounded(story.name,160)},input);
});

const penpot=design('penpot','Penpot','2.20.0 MCP','http',[
 field('baseUrl','Local Penpot MCP root','url'),field('sessionId','Connected Penpot tab session','text',false),
 field('fileId','File UUID'),field('pageId','Page UUID'),field('shapeId','Frame or shape UUID'),
 field('referenceUrl','Selected Penpot workspace link','url'),
 field('bundleHash','Approved design bundle SHA-256','text',false)
],async(input,ctx,snapshot)=>{
 const {sessionId,bundleHash}=binding(input,ctx);
 const fileId=selected(input,ctx,'fileId',UUID);
 const pageId=selected(input,ctx,'pageId',UUID);
 const id=selected(input,ctx,'shapeId',UUID);
 only(input,id);
 const link=referenceUrl(binding(input,ctx).referenceUrl);
 requireValue(!link.search&&link.href.length<=1800,'INVALID_URL','Use a bounded Penpot workspace link without access keys.');
 const [route,query]=link.hash.split('?');
 const location=new URLSearchParams(query);
 requireValue(route==='#/workspace'&&location.get('file-id')===fileId&&location.get('page-id')===pageId&&
  [...location.keys()].every(key=>['file-id','page-id','team-id'].includes(key)&&location.getAll(key).length===1)&&
  (!location.has('team-id')||UUID.test(location.get('team-id'))),
  'RESOURCE_SCOPE','The Penpot link must identify the selected file and page.');
 const authority=await authorize(ctx,'read');
 const data={id,fileId,pageId,url:link.href,mode:'link-only',freshness:{status:'unverified'},
  coverage:{file:'link-only',page:'link-only',shape:'link-only',image:'none'}};
 if(bundleHash){
  const saved=authority.designReference;
  requireValue(saved?.bundleHash===bundleHash&&saved?.manifest?.source?.tool==='penpot'&&
   saved.manifest.source.resourceId===fileId&&
   (ctx.configurationCheck||!saved.manifest.scope.storyIds.length||saved.manifest.scope.storyIds.includes(ctx.scope.workId))&&
   (!saved.manifest.scope.featureIds.length||saved.manifest.scope.featureIds.includes(ctx.scope.featureId)),
   'REFERENCE_MISSING','Select an approved Penpot export for this file and scope.');
  const verified=verifyBundle(saved,{projectId:authority.designStorageProjectId??ctx.scope.projectId});
  const assets=verified.manifest.files.filter(asset=>['image/png','image/svg+xml','image/jpeg','image/webp'].includes(asset.mediaType));
  requireValue(assets.length>0,'REFERENCE_MISSING','The approved bundle must contain a visual export.');
  return evidence({...data,revision:bundleHash,hash:bundleHash,mode:'saved-export',
   freshness:{status:'saved'},coverage:{file:'approved-bundle',page:'unverified',shape:'unverified',image:'approved-bundle'},
   assets,bundleHash},input);
 }
 if(!sessionId)return evidence(data,input);
 let nextId=0;
 async function rpc(method,params){
  const rpcId=++nextId;
  const body=await ctx.request({method:'POST',path:'/mcp',body:{jsonrpc:'2.0',id:rpcId,method,params}});
  requireValue(body?.id===rpcId&&!body.error&&body.result,'PENPOT_SESSION_UNAVAILABLE','Reconnect the selected Penpot tab.');
  return body.result;
 }
 let sourceRevision;
 const client=createPenpotAdapter({projectId:ctx.scope.projectId,fileId,sessionId,version:PENPOT_VERSION,
  listTools:()=>rpc('tools/list',{}),callTool:async params=>{
   const result=await rpc('tools/call',params);
   try{sourceRevision=JSON.parse(result.content[0].text).result.revision;}catch{}
   return result;
  }});
 // Run the existing file/page/shape and revision guards for every connected read.
 const exported=await client.exportBundle({projectId:ctx.scope.projectId,scope:{storyIds:[],featureIds:[ctx.scope.featureId].filter(Boolean)},
  pageId,shapeId:id,path:'screen.png'}).catch(error=>{
  if(error instanceof DesignReferenceError)error.safe=true;
  throw error;
 });
 const bytes=exported.files.get('screen.png');
 requireValue(Number.isSafeInteger(sourceRevision),'PENPOT_EXPORT_INVALID','Penpot did not return the source revision.');
 Object.assign(data,{revision:String(sourceRevision),hash:digest(bytes),mode:'live-read',
  freshness:{checkedAt:new Date().toISOString()},coverage:{file:'verified',page:'verified',shape:'verified',image:'png-export'}});
 if(snapshot&&bytes.length<=128*1024)data.image={mediaType:'image/png',base64:bytes.toString('base64')};
 else data.coverage.image='png-sha256';
 return evidence(data,input);
});

module.exports=[penpot,figma,storybook];

'use strict';
const {reject}=require('../tracking-docs/common.cjs');
const fixed={
 'research.tavily':'https://api.tavily.com/',
 'research.gemini':'https://generativelanguage.googleapis.com/',
 'tracking.linear':'https://api.linear.app/',
 'tracking.github-issues':'https://api.github.com/',
 'docs.notion':'https://api.notion.com/'
};
function baseUrl(providerId,value){
 let url;
 try{url=new URL(value||fixed[providerId]);}catch{reject('INVALID_URL','Enter the service base URL.');}
 const installed=providerId==='tracking.openproject'?(process.env.OPENPROJECT_ADOPTION_URL||process.env.OPENPROJECT_URL):
  providerId==='docs.outline'?process.env.OUTLINE_PLANNING_URL:null;
 const installedLocal=installed&&URL.canParse(installed)&&new URL(installed).origin===url.origin;
 const local=installedLocal||['outline','openproject-native','localhost','127.0.0.1','[::1]'].includes(url.hostname)&&
  ['tracking.openproject','docs.outline','design.penpot','design.storybook'].includes(providerId)||
  providerId==='design.penpot'&&['penpot-mcp','host.docker.internal'].includes(url.hostname);
 if((url.protocol!=='https:'&&!(local&&url.protocol==='http:'))||url.username||url.password||url.hash||url.search||
    (fixed[providerId]&&fixed[providerId]!==url.href))
  reject('INVALID_URL','Use the supported service base URL without credentials, query or fragment.');
 if(providerId.endsWith('-cloud')&&(!url.hostname.endsWith('.atlassian.net')||url.pathname!=='/'))
  reject('INVALID_URL','Enter the Atlassian Cloud tenant origin.');
 url.pathname=url.pathname.replace(/\/$/,'')+'/';
 return url.href;
}
function headersFor(connection,credential){
 const headers={Accept:'application/json','Content-Type':'application/json'};
 const token=credential?.token;
 switch(connection.providerId){
 case 'research.gemini':if(token)headers['x-goog-api-key']=token;break;
 case 'tracking.openproject':
  if(token)headers.Authorization='Basic '+Buffer.from('apikey:'+token).toString('base64');break;
 case 'tracking.jira-cloud':
 case 'docs.confluence-cloud':
  if(token)headers.Authorization='Basic '+Buffer.from(connection.config.account+':'+token).toString('base64');break;
 case 'tracking.linear':if(token)headers.Authorization=token;break;
 default:if(token)headers.Authorization='Bearer '+token;
 }
 if(connection.providerId==='docs.notion')headers['Notion-Version']='2025-09-03';
 if(connection.providerId==='tracking.github-issues')headers['X-GitHub-Api-Version']='2026-03-10';
 if(connection.providerId==='design.figma'&&token){delete headers.Authorization;headers['X-Figma-Token']=token;}
 if(connection.providerId==='design.penpot'){
  headers.Accept='application/json, text/event-stream';
  headers['MCP-Protocol-Version']='2025-03-26';
 }
 return headers;
}
async function read(response,limit){
 const chunks=[];let length=0;
 for await(const chunk of response.body||[]){
  length+=chunk.length;
  if(length>limit)reject('RESPONSE_TOO_LARGE','The provider response exceeded the transfer limit.');
  chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}
function transport(connection,credential,signal,fetcher){
 const base=new URL(connection.baseUrl),headers=headersFor(connection,credential);
 const native=require('../../tracker-transport.cjs');
 const trackerRoot=process.env.OPENPROJECT_ADOPTION_URL||process.env.OPENPROJECT_URL;
 const nativeTracker=!fetcher&&connection.providerId==='tracking.openproject'&&native.enabled()&&
  trackerRoot&&URL.canParse(trackerRoot)&&new URL(trackerRoot).href===base.href;
 // Match native commissioning's canonical Host while keeping the request on
 // the private Compose network. External connections retain their own origin.
 const managedTracker=!fetcher&&!nativeTracker&&process.env.AUTO_PM_INSTALLATION_SETUP==='1'&&
  connection.providerId==='tracking.openproject'&&base.href==='http://openproject/'&&
  trackerRoot&&URL.canParse(trackerRoot)&&new URL(trackerRoot).href===base.href;
 const fetchImpl=fetcher||fetch;
 let mcpSession;
 async function request({method,path,body,query}){
  if(!['GET','HEAD','POST','PUT','PATCH','DELETE'].includes(method)||typeof path!=='string'||!path.startsWith('/')||path.startsWith('//')||
    /[\\?#]|(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path))reject('INVALID_REQUEST','The provider request is outside the connection scope.');
  const url=new URL(path.slice(1),base);
  if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname))reject('INVALID_REQUEST','Provider requests must remain within the selected service.');
  for(const [key,value] of Object.entries(query||{}))if(value!==undefined)url.searchParams.set(key,String(value));
  const encoded=body===undefined?undefined:JSON.stringify(body);
  if(encoded&&Buffer.byteLength(encoded)>512000)reject('REQUEST_TOO_LARGE','The provider request exceeded the transfer limit.');
  if((nativeTracker||managedTracker)&&/^\/api\/v3(?:\/|$)/.test(url.pathname)&&credential?.token){
   signal?.throwIfAborted();
   const response=managedTracker?
    await native.request('http://127.0.0.1:18781',credential.token,method,url.pathname+url.search,body,{signal,endpoint:base}):
    await native.request(base,credential.token,method,url.href,body,{signal});
   if(!response.ok)throw Object.assign(Error('Provider request rejected'),{status:response.status});
   return response.json();
  }
  const response=await fetchImpl(url,{method,headers:mcpSession?{...headers,'Mcp-Session-Id':mcpSession}:headers,body:encoded,signal,redirect:'error'});
  if(!response.ok){await response.body?.cancel();throw Object.assign(Error('Provider request rejected'),{status:response.status});}
  if(connection.providerId==='design.penpot'){
   const session=response.headers.get('mcp-session-id');
   if(session){
    if(!/^[A-Za-z0-9_-]{1,200}$/.test(session)||mcpSession&&session!==mcpSession)
     reject('PENPOT_SESSION_UNAVAILABLE','Penpot returned an invalid MCP session.');
    mcpSession=session;
   }
   if(body?.id!==undefined&&!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){
    await response.body?.cancel();
    reject('PENPOT_JSON_REQUIRED','Enable JSON responses on the selected Penpot MCP server.');
   }
  }
  const penpot=connection.providerId==='design.penpot';
  const bytes=await read(response,(penpot?6:4)*1024*1024);
  if(!bytes.length)return null;
  try{return JSON.parse(bytes.toString('utf8'));}
  catch(error){
   if(penpot)reject('PENPOT_JSON_REQUIRED','The selected Penpot server returned invalid JSON.');
   throw error;
  }
 }
 let ready;
 return {
 async request(args){
  if(connection.providerId==='design.penpot'&&args.path==='/mcp'){
   ready??=(async()=>{
    const params={protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'Auto-PM design references',version:'1'}};
    const base={method:'POST',path:'/mcp'};
    const initialized=await request({...base,body:{jsonrpc:'2.0',id:0,method:'initialize',params}});
    if(initialized?.id!==0||initialized.result?.protocolVersion!==params.protocolVersion||initialized.error)
     reject('PENPOT_PROTOCOL_UNAVAILABLE','The selected Penpot MCP server did not negotiate the required protocol.');
    await request({...base,body:{jsonrpc:'2.0',method:'notifications/initialized'}});
   })();
   await ready;
  }
  return request(args);
 },
 async download({url}){
  const target=new URL(url);
  // The selected service origin is also the download boundary.
  if(target.origin!==base.origin||target.username||target.password||!target.pathname.startsWith(base.pathname))
   reject('DOWNLOAD_SCOPE','The export is outside the selected service.');
  const response=await fetchImpl(target,{signal,redirect:'error'});
  if(!response.ok){await response.body?.cancel();throw Object.assign(Error('Export rejected'),{status:response.status});}
  return read(response,4*1024*1024);
 }
 };
}
module.exports={baseUrl,transport};

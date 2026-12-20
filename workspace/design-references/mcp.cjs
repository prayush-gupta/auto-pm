'use strict';
// Bounded Streamable HTTP client for configured read-only design adapters.
const http=require('node:http'),https=require('node:https');
function client({endpoint,token,signal,provider='Penpot'}){
 if(!endpoint)throw Error(provider==='Penpot'?'Set PENPOT_MCP_URL on Workspace, or import exported files.':'Set STORYBOOK_MCP_URL on Workspace, or import exported files.');
 const url=new URL(endpoint);
 if(url.username||url.password||url.search||url.hash||!['http:','https:'].includes(url.protocol))throw Error('Use a credential-free MCP URL.');
 const local=['localhost','127.0.0.1','[::1]','host.docker.internal','penpot-mcp'].includes(url.hostname);
 if(!local&&url.protocol!=='https:')throw Error('Remote MCP requires HTTPS.');
 let session,id=0,initialized=false;
 async function rpc(method,params,notification=false){
  const target=!local?await require('../compatible-endpoint.cjs').destination(url.href):null;
  const body=JSON.stringify({jsonrpc:'2.0',...(notification?{}:{id:++id}),method,params});
  // Large native board writes can outlive a normal tool call. The outer
  // worker cancellation signal still applies throughout.
  const timeout=local&&provider==='Penpot'&&params?.name==='execute_code'?120000:30000;
  const response=await new Promise((resolve,reject)=>{
   const req=(url.protocol==='https:'?https:http).request(url,{method:'POST',agent:false,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout),
    ...(target?{lookup:(_host,opts,cb)=>cb(null,...(opts.all?[[{address:target.address,family:target.family}]]:[target.address,target.family]))}:{}),
    headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream',...(token?{Authorization:'Bearer '+token}:{}),...(session?{'Mcp-Session-Id':session}:{}),'MCP-Protocol-Version':'2025-03-26'}},res=>{
     if(res.statusCode<200||res.statusCode>=300){res.resume();reject(Error(provider+' MCP request failed; reconnect or import exports.'));return;}
     const chunks=[];let bytes=0;res.on('data',chunk=>{bytes+=chunk.length;if(bytes>6*1024*1024){res.destroy(Error('MCP export exceeds size limit.'));return;}chunks.push(chunk);});
     res.on('error',reject);res.on('end',()=>resolve({text:Buffer.concat(chunks).toString('utf8'),session:res.headers['mcp-session-id']}));
    });req.on('error',reject);req.end(body);
  });
  if(response.session)session=response.session;
  if(notification)return;
  const text=response.text;let payload;
  if(text.trim().startsWith('{'))payload=JSON.parse(text);
  else for(const line of text.split(/\r?\n/))if(line.startsWith('data:')){const item=JSON.parse(line.slice(5).trim());if(item.id===id)payload=item;}
  if(!payload||payload.error)throw Error(provider+' MCP response unavailable; reconnect or import exports.');
  return payload.result;
 }
 async function ready(){if(initialized)return;await rpc('initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'Auto-PM design references',version:'1'}});await rpc('notifications/initialized',{},true);initialized=true;}
 return {listTools:async()=>{await ready();return rpc('tools/list',{});},callTool:async args=>{await ready();return rpc('tools/call',args);}};
}
module.exports={client};

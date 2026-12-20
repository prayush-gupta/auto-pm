'use strict';
// Route the server's own public loopback origin through its private front door.
// This affects only provider requests; URL, Host, SNI and TLS validation stay intact.
function createTransport({origin,proxyHost,fetchImpl=fetch}){
 if(!proxyHost)return fetchImpl;
 const publicUrl=new URL(origin);
 if(publicUrl.protocol!=='https:'||publicUrl.hostname!=='localhost'||!/^[-a-z0-9.]+$/i.test(proxyHost))throw Error('Invalid local provider route');
 const dns=require('node:dns'),{Agent}=require('undici');
 const dispatcher=new Agent({connect:{lookup:(host,options,callback)=>dns.lookup(host===publicUrl.hostname?proxyHost:host,options,callback)}});
 return (url,options={})=>{
  if(new URL(url).origin!==publicUrl.origin)throw Error('Foreign provider request denied');
  return fetchImpl(url,{...options,dispatcher});
 };
}
module.exports={createTransport};

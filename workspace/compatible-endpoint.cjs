'use strict';
// The only network boundary for user-supplied compatible endpoints. Resolve all
// answers, pin one validated address, then check the TLS socket before sending
// headers/body. Adapters cannot opt out of redirects, destination or TLS checks.
const dns=require('node:dns').promises,net=require('node:net'),https=require('node:https');
const {Readable}=require('node:stream');
function baseUrl(value){
 if(typeof value!=='string'||value.length>2048||/[\x00-\x20\x7f]/.test(value))throw Error('Enter an HTTPS endpoint base URL.');
 let url;try{url=new URL(value);}catch{throw Error('Enter an HTTPS endpoint base URL.');}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)
  throw Error('Use HTTPS without URL credentials, query parameters or a fragment.');
 return url.href.replace(/\/+$/,'');
}
const blocked=new net.BlockList();
for(const [ip,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]])blocked.addSubnet(ip,prefix,'ipv4');
for(const [ip,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]])blocked.addSubnet(ip,prefix,'ipv6');
const globalV6=new net.BlockList();globalV6.addSubnet('2000::',3,'ipv6');
function publicAddress(ip){
 const type=net.isIP(ip);
 return type===4?!blocked.check(ip,'ipv4'):type===6&&globalV6.check(ip,'ipv6')&&!blocked.check(ip,'ipv6');
}
function sameAddress(a,b){
 const list=new net.BlockList();try{list.addAddress(b,net.isIP(b)===4?'ipv4':'ipv6');return list.check(a,net.isIP(a)===4?'ipv4':'ipv6');}catch{return false;}
}
async function destination(base,{lookup=dns.lookup}={}){
 const url=new URL(baseUrl(base)+'/chat/completions'),host=url.hostname.replace(/^\[|\]$/g,'');
 const addresses=net.isIP(host)?[{address:host,family:net.isIP(host)}]:await lookup(host,{all:true,verbatim:true});
 if(!addresses.length||addresses.some(item=>!publicAddress(item.address)))throw Error('Endpoint must resolve only to public Internet addresses.');
 return {url,host,address:addresses[0].address,family:addresses[0].family};
}
async function abortable(pending,signal){
 if(!signal)return pending;
 signal.throwIfAborted();
 let abort;
 try{return await Promise.race([pending,new Promise((_,reject)=>{abort=()=>reject(signal.reason||Error('Inference cancelled.'));signal.addEventListener('abort',abort,{once:true});})]);}
 finally{signal.removeEventListener('abort',abort);}
}
async function postChat(base,{key,body,signal,check=async()=>{}}){
 const target=await abortable(destination(base),signal);signal?.throwIfAborted();await check();signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  const req=https.request(target.url,{method:'POST',agent:false,rejectUnauthorized:true,autoSelectFamily:false,
   lookup:(_host,options,callback)=>callback(null,...(options.all?[[{address:target.address,family:target.family}]]:[target.address,target.family])),
   headers:{'Content-Type':'application/json','Accept':body.stream?'text/event-stream':'application/json','Authorization':'Bearer '+key},signal},response=>{
    const cleanup=()=>signal?.removeEventListener('abort',abort);
    response.once('close',cleanup);response.once('end',cleanup);
    if(response.statusCode>=300&&response.statusCode<400){response.destroy();reject(Error('Endpoint redirects are not allowed.'));return;}
    try{resolve(new Response(Readable.toWeb(response),{status:response.statusCode,headers:response.headers}));}catch{response.destroy();reject(Error('Endpoint returned an invalid HTTP response.'));}
   });
  const abort=()=>req.destroy(signal.reason instanceof Error?signal.reason:Error('Inference cancelled.'));
  signal?.addEventListener('abort',abort,{once:true});
  req.once('error',error=>{signal?.removeEventListener('abort',abort);reject(error);});
  req.once('socket',socket=>socket.once('secureConnect',()=>{
   if(!socket.authorized||!publicAddress(socket.remoteAddress)||!sameAddress(socket.remoteAddress,target.address)){
    req.destroy(Error('Endpoint connection destination did not match the approved public address.'));return;
   }
   // Recheck project authority/key existence after DNS and the TLS handshake.
   Promise.resolve().then(check).then(()=>{signal?.throwIfAborted();req.end(JSON.stringify(body));}).catch(error=>req.destroy(error));
  }));
 });
}
module.exports={baseUrl,publicAddress,destination,postChat};

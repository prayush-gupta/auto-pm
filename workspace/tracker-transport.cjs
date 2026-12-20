'use strict';
const http=require('node:http');
// The legacy environment name is accepted as an installation-wide alias only.
function enabled(){return (process.env.AUTO_PM_NATIVE_TRACKER??process.env.AUTO_PM_CALCULATOR_NATIVE_TRACKER)==='1';}
function request(root,token,method,path,body,{endpoint=process.env.AUTO_PM_NATIVE_TRACKER_DIRECT==='1'?root:'http://openproject-native',redirects=3,deadline=Date.now()+45000,signal=require('./project-control.cjs').signal()}={}){
 const canonical=new URL(root),target=new URL(path,canonical);
 if(target.origin!==canonical.origin)throw Error('Tracker link changed its bound origin');
 const destination=new URL(target.pathname+target.search,endpoint);
 const data=body===undefined?undefined:JSON.stringify(body);
 return new Promise((resolve,reject)=>{
  const req=http.request(destination,{method,signal,headers:{Host:canonical.host,Authorization:'Basic '+Buffer.from('apikey:'+token).toString('base64'),'Content-Type':'application/json',...(data?{'Content-Length':Buffer.byteLength(data)}:{})}},res=>{
   if([301,302,303,307,308].includes(res.statusCode)&&res.headers.location){
    res.resume();
    const next=new URL(res.headers.location,target);
    if(!redirects||next.origin!==canonical.origin||!next.pathname.startsWith('/api/v3/')||(!['GET','HEAD'].includes(method)&&![307,308].includes(res.statusCode))){reject(Error('Tracker redirect changed its bound API contract'));return;}
    request(root,token,method,next.href,body,{endpoint,redirects:redirects-1,deadline,signal}).then(resolve,reject);return;
   }
   const chunks=[];let length=0;
   res.on('data',chunk=>{length+=chunk.length;if(length>8*1024*1024)req.destroy(Error('Tracker response exceeds safe transfer budget'));else chunks.push(chunk);});
   res.on('error',reject);
   res.on('end',()=>{try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));resolve({ok:res.statusCode>=200&&res.statusCode<300,status:res.statusCode,json:async()=>value});}catch{reject(Error('Tracker returned an invalid JSON response'));}});
  });
  const timer=require("./timeout-policy.cjs").timer("workspace.calculator-tracker-transport.deadline.1",()=>req.destroy(Error('Tracker request deadline exceeded')),Math.max(1,deadline-Date.now()));timer.unref();
  req.on('close',()=>clearTimeout(timer));req.on('error',reject);
  req.end(data);
 });
}
module.exports={enabled,request};

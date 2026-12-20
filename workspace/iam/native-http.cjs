'use strict';
function transport({baseUrl,authorization,isolated=false,fetchImpl=fetch}){
 const origin=new URL(baseUrl);
 if(origin.username||origin.password||origin.search||origin.hash||origin.pathname!=='/'||
  (origin.protocol!=='https:'&&!(isolated&&origin.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(origin.hostname))))throw Error('Secure integration origin required');
 if(typeof authorization!=='string'||!authorization||/[\r\n]/.test(authorization))throw Error('Integration authentication required');
 return async function request(route,method='GET',body){
  const target=new URL(route,origin);if(target.origin!==origin.origin)throw Error('Foreign integration origin');
  let response;
  try{response=await fetchImpl(target,{method,headers:{Authorization:authorization,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.iam.native-http.request.1",5000)});}catch{throw Error('Integration unavailable');}
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw Object.assign(Error('Integration request failed ('+response.status+' '+method+' '+target.pathname+')'),{status:response.status});}
  if(response.status===204)return null;
  const reader=response.body?.getReader();if(!reader)throw Error('Empty integration response');let bytes=0,chunks=[];
  try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>262144)throw Error('Integration response too large');chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('Invalid integration response');}
 };
}
module.exports={transport};

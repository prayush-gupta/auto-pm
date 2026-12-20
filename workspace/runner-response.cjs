'use strict';
async function read(response,path){
 const text=await response.text();
 let data;
 try{data=JSON.parse(text);}catch{
  throw Object.assign(Error('Runner Foundation '+response.status+' ('+path+'): '+(response.ok?'invalid JSON response':'service unavailable; inspect Runner logs and repository mounts')),{status:response.status,code:'INVALID_RUNNER_RESPONSE'});
 }
 if(!response.ok)throw Object.assign(Error('Runner Foundation '+response.status+' ('+path+'): '+JSON.stringify(data?.error||data?.detail||'request failed')),{status:response.status,code:'RUNNER_REQUEST_FAILED'});
 return data;
}
module.exports={read};

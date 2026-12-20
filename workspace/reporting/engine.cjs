'use strict';
const fs=require('node:fs');
function binding(project){
 const file=process.env.AUTO_PM_REPORTING_BINDINGS;if(!file)throw Object.assign(Error('Reporting engine is not configured'),{status:503});
 let all;try{all=JSON.parse(fs.readFileSync(file,'utf8'));if(!all||typeof all!=='object'||Array.isArray(all))throw Error();}catch{throw Object.assign(Error('Reporting engine binding is unavailable'),{status:503});}
 const b=all.shared||all[project];
 if(!b?.origin||!b?.tokenFile)throw Object.assign(Error('This project has no reporting engine binding'),{status:503});
 const url=new URL(b.origin);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Invalid reporting engine binding');
 // Dedicated project engine origins cannot be reused, including aliases written identically.
 if(!all.shared&&Object.entries(all).some(([id,v])=>id!==project&&v.origin===b.origin))throw Error('Legacy project engine bindings must have distinct origins');
 let token;try{token=fs.readFileSync(b.tokenFile,'utf8').trim();if(!token)throw Error();}catch{throw Object.assign(Error('Reporting engine credential is unavailable'),{status:503});}
 return {origin:url.origin,token};
}
async function call(project,action,body,signal){
 if(!['list','create','design','restore','clear','sync','capabilities','data-state'].includes(action))throw Error('Unsupported engine operation');
 const b=binding(project),requestSignal=require('../project-control.cjs').signal(signal?AbortSignal.any([signal,require("./../timeout-policy.cjs").signal("workspace.reporting.engine.request.1",90000)]):require("./../timeout-policy.cjs").signal("workspace.reporting.engine.request.2",90000));
 let response;
 for(let attempt=0;attempt<4;attempt++){response=await fetch(b.origin+`/api/features/${project}/reports/engine/autopm/`+action,{method:'POST',headers:{'Content-Type':'application/json','X-AutoPM-Bridge':b.token,'X-AutoPM-Project':project},body:JSON.stringify(body||{}),signal:requestSignal,redirect:'error'});
  if(response.status!==429||attempt===3)break;
  await response.body?.cancel();
  await require('node:timers/promises').setTimeout(require("./../timeout-policy.cjs").value("workspace.reporting.engine.socket.1",1100),undefined,{signal:requestSignal});
 }
 if(!response.ok)throw Object.assign(Error(`Reporting engine ${action} failed (${response.status})`),{status:response.status===409?409:503,nativeRejected:response.status===409});
 return response.json();
}
async function proxy({project,req,res,url,body}){
 const b=binding(project),prefix=`/api/features/${project}/reports/engine`,path=url.pathname.slice(prefix.length)||'/';
 if(path.startsWith('/autopm/')&&path!=='/autopm/concurrency.js'||/\/login|\/logout/.test(path))throw Object.assign(Error('Use Auto-PM reporting controls'),{status:403});
 if(!['GET','HEAD','POST','PUT','DELETE'].includes(req.method))throw Object.assign(Error('Unsupported engine method'),{status:405});
 const headers={'X-AutoPM-Bridge':b.token,'X-AutoPM-Project':project,'X-Forwarded-Prefix':prefix,'Accept':req.headers.accept||'*/*'};
 for(const key of ['cookie','x-csrftoken','referer','if-match'])if(req.headers[key])headers[key]=req.headers[key];
 const payload=['GET','HEAD'].includes(req.method)?undefined:Buffer.from(JSON.stringify(body||{}));
 // The tenant gateway reads a fixed-length request. A chunked write loses the chart query.
 if(payload){headers['Content-Type']='application/json';headers['Content-Length']=payload.length;}
 await new Promise((resolve,reject)=>{
  const target=new URL(prefix+path+url.search,b.origin),client=require(target.protocol==='https:'?'node:https':'node:http');
  const upstream=client.request(target,{method:req.method,headers,timeout:require("./../timeout-policy.cjs").value("workspace.reporting.engine.timeout.1",90000),signal:require('../project-control.cjs').signal()},response=>{
   const out={'Cache-Control':'no-store','X-Frame-Options':'SAMEORIGIN','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'"};
   for(const key of ['content-type','content-disposition','etag','x-autopm-revision','content-encoding'])if(response.headers[key])out[key]=response.headers[key];
   if(response.headers['set-cookie'])out['Set-Cookie']=response.headers['set-cookie'];
   if(response.headers.location){const location=new URL(response.headers.location,b.origin);if(location.origin!==b.origin){response.destroy();reject(Error('Engine redirect outside project'));return;}out.Location=location.pathname.startsWith(prefix)?location.pathname+location.search:prefix+location.pathname+location.search;}
   res.writeHead(response.statusCode,out);response.pipe(res);response.on('end',resolve);response.on('error',error=>{if(res.destroyed||res.writableEnded)resolve();else reject(error);});
  });
  upstream.on('timeout',()=>upstream.destroy(Error('Reporting engine timed out')));upstream.on('error',error=>{if(res.destroyed||res.writableEnded)resolve();else reject(error);});
  res.once('close',()=>{upstream.destroy();resolve();});
  upstream.end(payload);
 });
}
module.exports={binding,call,proxy};

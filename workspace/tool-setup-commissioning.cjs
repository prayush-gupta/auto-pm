'use strict';
// Fixed managed endpoints only. Credentials use the existing encrypted platform
// key store, with a separate purpose so inference can never consume them.
const {randomUUID}=require('node:crypto');
const {send}=require('./setup-transport.cjs');
const {masterStore,context}=require('./project-api-keys.cjs');
const endpoints={n8n:'http://n8n:5678',openproject:'http://openproject',outline:'http://outline:3000'};
const fail=()=>Object.assign(Error('Complete native account setup and supply a permitted API key, then verify again.'),{status:503});
function openProject(key,path='/api/v3/users/me',signal){
 // Node fetch rewrites Host. OpenProject requires its configured canonical host;
 // the destination and Host are both fixed packaging data, never caller input.
 return new Promise((resolve,reject)=>{
  const req=require('node:http').get(endpoints.openproject+path,{
   headers:{Host:'127.0.0.1:18781',...(key?{Authorization:'Basic '+Buffer.from('apikey:'+key).toString('base64')}:{})},
   signal
  },res=>{
   if(!key){
    res.resume();
    if(res.statusCode===200)return resolve();
    return reject(Object.assign(fail(),{retryable:res.statusCode>=500}));
   }
   let raw='';
   res.on('data',chunk=>{raw+=chunk;if(raw.length>65536)res.destroy(fail());});
   res.on('error',reject);
   res.on('end',()=>{try{if(res.statusCode!==200)throw fail();resolve(JSON.parse(raw));}catch{reject(fail());}});
  });
  req.on('error',reject);
 });
}
async function verify(tool,key,signal){
 if(!key)throw fail();
 if(!Object.hasOwn(endpoints,tool))throw fail();
 const options={signal};
 let path;
 if(tool==='n8n'){path='/api/v1/workflows?limit=1';options.headers={'X-N8N-API-KEY':key};}
 if(tool==='openproject'){path='/api/v3/users/me';options.headers={Host:'127.0.0.1:18781',Authorization:'Basic '+Buffer.from('apikey:'+key).toString('base64')};}
 if(tool==='outline'){path='/api/auth.info';options.method='POST';options.headers={Authorization:'Bearer '+key,'Content-Type':'application/json'};options.body='{}';}
 try{
  let data;
  if(tool==='openproject')data=await openProject(key,undefined,signal);
  else{
   const response=await send(endpoints[tool]+path,options);
   if(!response.ok)throw fail();
   data=await response.json();
  }
  if(tool==='n8n'&&!Array.isArray(data.data)||tool==='openproject'&&(!data.id||data._type!=='User')||
     tool==='outline'&&(!data.data?.user?.id||!data.data?.team?.id))throw fail();
  if(tool==='openproject'){
   const packages=await openProject(key,'/api/v3/work_packages?pageSize=1',signal);
   if(!Array.isArray(packages._embedded?.elements))throw fail();
  }
  if(tool==='outline'){
   const response=await send(endpoints.outline+'/api/collections.list',options);
   if(!response.ok||!Array.isArray((await response.json()).data))throw fail();
  }
 }catch{throw fail();}
}
async function probe(db,tool,signal){
 const row=(await db.query('SELECT id,sealed FROM pm_workspace.project_api_keys WHERE managed_tool=$1 AND project IS NULL AND deleted_at IS NULL',[tool])).rows[0];
 if(!row)throw fail();
 return verify(tool,masterStore().open(row.sealed,context(null,row.id)),signal);
}
async function save(db,tool,key){
 if(typeof key!=='string'||!key||key.length>8192||/[\x00-\x20\x7f]/.test(key))throw fail();
 await verify(tool,key);
 const prior=(await db.query('SELECT id FROM pm_workspace.project_api_keys WHERE managed_tool=$1 AND deleted_at IS NULL FOR UPDATE',[tool])).rows[0];
 const id=prior?.id||randomUUID();
 const sealed=masterStore().seal(key,context(null,id));
 if(prior)await db.query('UPDATE pm_workspace.project_api_keys SET sealed=$2,last_four=$3,updated_at=now() WHERE id=$1',[id,sealed,key.slice(-4)]);
 else await db.query('INSERT INTO pm_workspace.project_api_keys(id,project,label,base_url,sealed,last_four,managed_tool) VALUES($1,NULL,$2,$3,$4,$5,$6)',[id,'Managed '+tool,endpoints[tool],sealed,key.slice(-4),tool]);
}
module.exports={probe,save,endpoints,ready:signal=>openProject(null,'/login',signal)};

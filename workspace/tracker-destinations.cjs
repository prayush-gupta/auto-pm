'use strict';
const {createHash}=require('node:crypto');
const path='/api/v3/projects';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const positive=id=>Number.isSafeInteger(id)&&id>0;
function failure(status,message){return Object.assign(Error(message),{status});}

// Use the planning connector's instance, transport restrictions and credentials.
// Project management rights and ownership checks belong to the hierarchy route.
function destinations(call=(...args)=>require('./planning-setup.cjs').tracker()(...args)){
 async function request(method,url,body){
  try{return await call(method,url,body);}
  catch(error){
   const code=Number(error.status||/^OpenProject setup returned HTTP (\d+)$/.exec(error.message)?.[1]);
   if(code===403||code===401)throw failure(403,'OpenProject denied access. Check the integration permissions.');
   if(code===405||code===501)throw failure(405,'This OpenProject connection does not support project creation.');
   if(code===409||code===422)throw failure(409,'OpenProject rejected the request. Check the project details.');
   throw failure(503,'OpenProject is unavailable. Check the connection and retry.');
  }
 }
 function describe(row){
  if(!positive(row?.id)||typeof row.name!=='string'||typeof row.identifier!=='string'||typeof row.active!=='boolean')
   throw failure(503,'OpenProject returned incomplete project details.');
  const {id,name,identifier,_links:links}=row;
  const writable=links?.workPackages?.href&&(links.createWorkPackage?.href||links.createWorkPackageImmediately?.href);
  return {id,name,identifier,status:!row.active?'archived':writable?'configured':'forbidden'};
 }
 async function validate(id){
  const empty={id,name:null,identifier:null};
  if(id==null)return {...empty,status:'unconfigured'};
  if(!positive(id))throw failure(400,'Select an OpenProject project.');
  try{
   const row=await request('GET',path+'/'+id);
   if(!row)return {...empty,status:'missing'};
   if(row.id!==id)return {...empty,status:'unavailable'};
   return describe(row);
  }catch(error){return {...empty,status:error.status===403?'forbidden':'unavailable'};}
 }
 async function search({query='',page=1}){
  if(typeof query!=='string'||query.length>255||!positive(page)||page>1000000)
   throw failure(400,'Invalid project search or page.');
  const params=new URLSearchParams({offset:page,pageSize:20});
  if(query.trim())params.set('filters',JSON.stringify([{nameAndIdentifier:{operator:'~',values:[query.trim()]}}]));
  const result=await request('GET',path+'?'+params);
  const rows=result?._embedded?.elements;
  if(!Array.isArray(rows)||!Number.isSafeInteger(result.total)||result.total<0)
   throw failure(503,'Could not read the OpenProject project list.');
  return {items:rows.map(describe),more:(page-1)*(result.pageSize||20)+rows.length<result.total};
 }
 async function create({name,requestKey,projectId,featureId}){
  if(typeof name!=='string'||!name.trim()||name.trim().length>255||/[\x00-\x1f]/.test(name)||
     ![requestKey,projectId,...(featureId==null?[]:[featureId])].every(v=>typeof v==='string'&&uuid.test(v)))
   throw failure(400,'Provide a valid project name and creation request.');
  name=name.trim();
  // Unique native identifier is the recovery key even if the HTTP response
  // or the local transaction was lost. Changed input must never create a twin.
  const scope=[projectId,featureId,requestKey].join('/').toLowerCase();
  const identifier='autopm-'+createHash('sha256').update(scope).digest('hex').slice(0,32);
  const lookup=()=>request('GET',path+'/'+identifier);
  let row=await lookup();
  if(!row){
   try{row=await request('POST',path,{name,identifier,public:false});}
   catch(error){
    if(![409,503].includes(error.status))throw error;
    row=await lookup();
    if(!row)throw error;
   }
  }
  if(row?.identifier!==identifier||row.public!==false||row.name!==name)
   throw failure(409,'Could not verify the private project. Check existing projects before retrying.');
  return describe(row);
 }
 return {search,validate,create};
}
module.exports={...destinations(),destinations};

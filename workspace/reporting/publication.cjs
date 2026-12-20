'use strict';
const crypto=require('node:crypto'),service=require('./service.cjs'),{transaction}=require('../iam/transaction.cjs');
const fetch=(url,options={})=>globalThis.fetch(url,{...options,signal:require('../project-control.cjs').signal(options.signal)});
const md=v=>String(v??'Unavailable').replace(/[\\|\[\]<>]/g,'\\$&').replace(/\r?\n/g,' ');
function client(featureId){
 return require('../planning-outline.cjs').outlineClient({featureId});
}
async function upload(call,documentId,name,png,featureId){
 const data=Buffer.from(png,'base64'),attachment=await call('attachments.create',{documentId,name,contentType:'image/png',size:data.length});
 return require('../project-tracker.cjs').withService({featureId},'docs.outline',async({endpoint:origin,token})=>{
 const endpoint=new URL(attachment.uploadUrl||attachment.url,origin);
 // Never forward the Outline token to S3. Local file uploads need it.
 const local=endpoint.origin===new URL(origin).origin;
 const headers=local?{Authorization:'Bearer '+token}:{};
 let body,method;
 if(attachment.mode==='put'){method='PUT';body=data;Object.assign(headers,attachment.headers||{});headers['Content-Type']='image/png';}
 else{method='POST';body=new FormData();for(const [k,v]of Object.entries(attachment.form||{}))body.append(k,String(v));body.append('file',new Blob([data],{type:'image/png'}),name);}
 const r=await fetch(endpoint,{method,headers,body,redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.reporting.publication.request.2",60000)});if(!r.ok)throw Error('Outline durable asset upload failed ('+r.status+')');
 return attachment.attachment?.url||attachment.url;
 });
}
async function publish(pool,project,id,operationId,job,call=client(project)){
 if(!/^[a-f0-9-]{36}$/.test(operationId||''))throw Error('Publication operation UUID required');
 const requestHash=job?require('./operations.cjs').hash({id,job:job.id,design:job.designToken,plan:job.planDigest}):null;
 const owner=crypto.randomUUID();
 // Reserve immutable content and a stable remote identity in a short transaction.
 const r=await transaction(pool,async db=>{
  await service.report(db,project,id);
  await require('../timeout-policy.cjs').database(db,'reporting');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['report-publish:'+operationId]);
  const existing=(await db.query('SELECT * FROM pm_reporting.publications WHERE operation_id=$1 AND project_id=$2 AND report_id=$3 FOR UPDATE',[operationId,project,id])).rows[0];
  if(existing){
   if(requestHash&&existing.request_hash&&existing.request_hash!==requestHash)throw Object.assign(Error('Publication operation inputs changed'),{status:409});
   if(existing.state==='published')return existing;
   if(existing.lease_until&&new Date(existing.lease_until)>new Date())throw Object.assign(Error('Publication is running; retry the same operation ID'),{status:409});
  }
  if(!existing&&!job)throw Object.assign(Error('Publication operation unavailable'),{status:404});
  const p=await service.project(db,project),collectionId=p.content.outlineCollection?.id;
  if(!collectionId)throw Error('Bind the project Outline collection first');
  if(!existing)return (await db.query(`INSERT INTO pm_reporting.publications(operation_id,project_id,report_id,document_id,design_token,request_hash,payload,owner,lease_until)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,${require("./../timeout-policy.cjs").sqlExpiry("workspace.reporting.publication.lease.1","now()")}) RETURNING *`,[operationId,project,id,crypto.randomUUID(),job.designToken,requestHash,{job:Object.fromEntries(['id','title','designToken','planDigest','plan','items','refreshedAt','scope'].filter(k=>job[k]!==undefined).map(k=>[k,job[k]])),collectionId,rootId:p.content.outlineCollection.rootId,projectName:p.name,publishedAt:new Date().toISOString()},owner])).rows[0];
  return (await db.query(`UPDATE pm_reporting.publications SET owner=$2,lease_until=${require("./../timeout-policy.cjs").sqlExpiry("workspace.reporting.publication.lease.2","now()")} WHERE operation_id=$1 RETURNING *`,[operationId,owner])).rows[0];
 });
 if(r.state==='published')return {documentId:r.document_id,state:'published'};
 const lease=await require('../renewable-lease.cjs').acquire({key:'workspace.reporting.publication.lease.1',renew:async()=>{
  const result=await pool.query(`UPDATE pm_reporting.publications SET lease_until=${require('../timeout-policy.cjs').sqlExpiry('workspace.reporting.publication.lease.1')} WHERE operation_id=$1 AND project_id=$2 AND owner=$3 AND state<>'published' AND lease_until>clock_timestamp() RETURNING operation_id`,[operationId,project,owner]);
  return result.rowCount===1;
 }});
 const remote=call;call=(action,body)=>lease.run(()=>remote(action,body,lease.signal));
 const finish=async(recovered=false)=>{
  await lease.stop();lease.check();
  const saved=await pool.query("UPDATE pm_reporting.publications SET state='published',published_at=now(),error=NULL,payload=NULL,lease_until=NULL WHERE operation_id=$1 AND project_id=$2 AND owner=$3 AND lease_until>clock_timestamp() RETURNING document_id",[operationId,project,owner]);
  if(!saved.rowCount)throw Error('Publication lease changed; retry the same operation ID');
  return {documentId:r.document_id,state:'published',...(recovered?{recovered:true}:{})};
 };
 try{
  // No checked-out database connection or transaction during Outline I/O.
  const collectionId=r.payload?.collectionId;
  let document;try{document=await call('documents.info',{id:r.document_id});}catch(e){if(e.status!==404)throw e;}
  const marker='Auto-PM publication operation: '+operationId;
  // An existing published page is proof that a prior attempt finished, even if its
  // database acknowledgement was lost. Never overwrite historical publication.
  if(document?.publishedAt&&document.text?.includes(marker)){
   return await finish(true);
  }
  if(!r.payload)throw Object.assign(Error('Publication content expired; remote receipt unavailable. Prepare a new publication.'),{status:409});
  job=r.payload.job;
  const selected=new Set(job.plan.slides.filter(s=>s.included!==false).flatMap(s=>s.items||[]));
  const selectedItems=job.plan.slides.some(s=>Array.isArray(s.items))?job.items.filter(item=>selected.has(item.key)):job.items;
  if(!document)document=await call('documents.create',{id:r.document_id,collectionId,...(r.payload.rootId?{parentDocumentId:r.payload.rootId}:{}),title:job.title+' — '+new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Dubai'}),text:marker,publish:false});
  if(document.collectionId!==collectionId||document.id!==r.document_id)throw Error('Outline publication scope mismatch');
  let text=`# ${job.title}\n\nProject: ${md(r.payload.projectName)} (${project})\n\nData: ${job.refreshedAt}\n\nPublished: ${r.payload.publishedAt}\n\nDesign: ${job.designToken}\n\n${marker}\n\n`;
  if(job.scope)text+='Filter scope: '+md(JSON.stringify(job.scope))+'\n\n';
  for(const item of selectedItems){text+='## '+md(item.title)+'\n\n';if(item.kind==='image'){for(const [index,image]of (item.images||[item.image]).entries()){const url=await lease.run(()=>upload(call,r.document_id,'report-'+item.key+'-'+index+'.png',image,project));if(!url)throw Error('Outline attachment URL missing');text+=`![${md(item.title)}](${url})\n\n`;}if(item.supplement){const t=item.supplement;text+='### Undated work\n\n| '+t.columns.map(md).join(' | ')+' |\n| '+t.columns.map(()=>'---').join(' | ')+' |\n'+t.rows.map(row=>'| '+t.columns.map(c=>md(row[c])).join(' | ')+' |').join('\n')+'\n\n';}}else if(item.kind==='table'){text+='| '+item.columns.map(md).join(' | ')+' |\n| '+item.columns.map(()=>'---').join(' | ')+' |\n'+item.rows.map(row=>'| '+item.columns.map(c=>md(row[c])).join(' | ')+' |').join('\n')+'\n\n';}else text+=md(item.text)+'\n\n';}
  for(const slide of job.plan.slides)if(slide.included!==false&&slide.commentary)text+='### Commentary\n\n'+slide.commentary+'\n\n';
  const published=await call('documents.update',{id:r.document_id,text,publish:true});if(!published.publishedAt)throw Error('Outline did not confirm publication');
  return await finish();
 }catch(error){
  await pool.query("UPDATE pm_reporting.publications SET error=$3,lease_until=NULL WHERE operation_id=$1 AND owner=$2",[operationId,owner,String(error.message).slice(0,300)]);
  throw error;
 }finally{await lease.stop();}
}
module.exports={publish,upload,client};

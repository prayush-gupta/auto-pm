// Local persistent producer outbox. Atomic files survive process/DB/network interruption.
const fs=require('node:fs/promises'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {validate,producerEnvelope}=require('./live-desk-contracts.cjs');
function directory(){return process.env.AUTO_PM_LIVE_OUTBOX_DIR||null;}
function filename(e){const hash=value=>createHash('sha256').update(value).digest('hex');return hash(e.output_id||e.activity_id)+'-'+String(e.chunk_index??Date.parse(e.occurred_at)).padStart(20,'0')+'-'+hash(e.event_uid)+'-'+randomUUID()+'.json';}
async function append(event,root=directory()){
 if(!root)throw Error('Persistent activity outbox is not configured');
 const e=validate(event),safe=producerEnvelope(e);
 await fs.mkdir(root,{recursive:true});
 const entries=await fs.readdir(root);if(entries.length>=10000)throw Error('Persistent activity outbox capacity reached');
 const target=path.join(root,filename(e)),temporary=path.join(root,'.'+randomUUID()+'.tmp');
 const file=await fs.open(temporary,'wx',0o600);
 try{await file.writeFile(JSON.stringify(safe));await file.sync();}finally{await file.close();}
 await fs.rename(temporary,target);
 const dir=await fs.open(root,'r');try{await dir.sync();}finally{await dir.close();}
 return target;
}
async function recoverTemporary(root,{olderThanMs=60000}={}){
 let recovered=0;
 for(const name of (await fs.readdir(root)).filter(n=>n.startsWith('.')&&n.endsWith('.tmp'))){
  const file=path.join(root,name);let stat;try{stat=await fs.stat(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}
  if(Date.now()-stat.mtimeMs<olderThanMs)continue;
  try{const e=validate(JSON.parse(await fs.readFile(file,'utf8')));await fs.rename(file,path.join(root,filename(e)));recovered++;}
  catch(error){if(error.code==='ENOENT')continue;await fs.rename(file,file+'.quarantined');}
 }
 return recovered;
}
async function drain(pool,{root=directory(),limit=100}={}){
 if(!root)return 0;await fs.mkdir(root,{recursive:true});await recoverTemporary(root);let delivered=0;
 for(const name of (await fs.readdir(root)).filter(n=>/^[a-f0-9]{64}-[0-9]{20}-[a-f0-9]{64}-[a-f0-9-]{36}\.json$/.test(n)).sort().slice(0,limit)){
  const file=path.join(root,name);let event;
  try{event=JSON.parse(await fs.readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')continue;throw error;}
  try{await require('./live-desk.cjs').ingest(pool,event);}catch(error){if(error.message==='Event identity conflict'){await fs.rename(file,file+'.quarantined');await require('./live-desk.cjs').ingest(pool,{event_uid:'spool-gap:'+randomUUID(),project_id:event.project_id,activity_id:'recording-gap:'+randomUUID(),source:'outbox',type:'stream.gap_detected',payload:{summary:'An activity record conflicted with an existing identity. Other work continues; operator review is required.'}});continue;}throw error;}
  await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});delivered++;
 }
 return delivered;
}
async function health(root=directory()){if(!root)return {configured:false};try{const entries=await fs.readdir(root);return {configured:true,pending:entries.filter(n=>n.endsWith('.json')).length,quarantined:entries.filter(n=>n.endsWith('.quarantined')).length,capacity:10000};}catch{return {configured:true,unavailable:true};}}
module.exports={append,drain,health,recoverTemporary};

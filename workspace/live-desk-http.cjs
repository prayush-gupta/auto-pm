const desk=require('./live-desk.cjs');
async function stream(pool,req,res,projectId,url){
 let after=desk.cursor(req.headers['last-event-id']||url.searchParams.get('after')||'0'),closed=false,running=false,lastHeartbeat=0;
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders?.();
 const close=()=>{closed=true;clearInterval(timer);};res.on('close',close);
 async function pump(){
  if(closed||running)return;running=true;
  try{
   if(!(await require('./access.cjs').access(pool,req)).allowed){res.end();return;}
   const rows=await desk.events(pool,projectId,{after});
   for(const row of rows){if(closed)return;after=String(row.id);if(!res.write(`id: ${row.id}\nevent: activity\ndata: ${JSON.stringify(row)}\n\n`)){
    // Close on backpressure. The durable cursor permits lossless reconnect, with browser deduplication.
    res.end();return;
   }}
   if(Date.now()-lastHeartbeat>15000){res.write(': heartbeat\n\n');lastHeartbeat=Date.now();}
  }catch{if(!closed){res.write('event: unavailable\ndata: {"message":"Activity connection is recovering"}\n\n');res.end();}}
  finally{running=false;}
 }
 const timer=setInterval(pump,200);timer.unref();await pump();
}
async function handle({pool,req,res,url,projectId,part,body,identity,json}){
 if(!(await pool.query('SELECT id FROM pm_workspace.features WHERE id=$1',[projectId])).rowCount)return json(res,404,{error:'Project unavailable'});
 if(req.method==='GET'){
  if(part==='control')return json(res,200,{state:(await pool.query('SELECT state FROM pm_workspace.execution_controls WHERE project=$1',[projectId])).rows[0]?.state||'running'});
  if(part==='auto-mode')return json(res,200,await require('./live-desk-auto.cjs').settings(pool,projectId));
  if(part==='summary')return json(res,200,await require('./live-desk-summary.cjs').summary(pool,projectId));
  if(part==='status')return json(res,200,{recording:require('./live-desk-model.cjs').status(),spool:await require('./live-desk-spool.cjs').health(),outbox:await require('./live-desk-outbox.cjs').health(pool)});
  if(part==='open'){const destination=await require('./live-desk-links.cjs').resolve(pool,projectId,url.searchParams.get('kind'),url.searchParams.get('id')||'',{workspaceOrigin:url.origin,artifactId:url.searchParams.get('artifact'),version:Number(url.searchParams.get('version'))});if(!destination)return json(res,404,{error:'Authoritative page unavailable'});res.writeHead(303,{Location:destination});return res.end();}
  if(part==='stream')return stream(pool,req,res,projectId,url);
  if(part==='events')return json(res,200,await desk.events(pool,projectId,{after:url.searchParams.get('after')}));
  if(part==='actions'){await require('./live-desk-native.cjs').sync(pool,projectId);return json(res,200,await desk.actions(pool,projectId));}
  if(part==='activity')return json(res,200,await desk.detail(pool,projectId,url.searchParams.get('id')));
  if(part==='artifact-lineage')return json(res,200,(await pool.query('SELECT id,version,parent_version,content_hash,content_kind,author,publication_state,created_at FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 ORDER BY version DESC LIMIT 100',[projectId,url.searchParams.get('id')])).rows);
  if(part==='artifact-compare'){const id=url.searchParams.get('id'),before=await desk.artifact(pool,projectId,id,Number(url.searchParams.get('from'))),after=await desk.artifact(pool,projectId,id,Number(url.searchParams.get('to')));if(!before||!after)return json(res,404,{error:'Comparison version unavailable'});return json(res,200,{before,after});}
  if(part==='artifact-content'){const row=(await pool.query('SELECT content,content_kind FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 AND version=$3',[projectId,url.searchParams.get('id'),Number(url.searchParams.get('version'))])).rows[0];if(!row)return json(res,404,{error:'Version unavailable'});res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Content-Security-Policy':"default-src 'none'; sandbox",'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'});return res.end(row.content);}
  if(part==='artifact')return json(res,200,await desk.artifact(pool,projectId,url.searchParams.get('id'),Number(url.searchParams.get('version'))));
  if(part==='history')return json(res,200,await desk.history(pool,projectId,Object.fromEntries(url.searchParams)));
 }
 if(req.method==='POST'&&part==='auto-mode')return json(res,200,await require('./live-desk-auto.cjs').configure(pool,projectId,body,identity.login||identity.userId||'local operator'));
 if(req.method==='POST'&&part==='retry-application')return json(res,202,await require('./live-desk-commands.cjs').retry(pool,projectId,body,identity.login||'local operator'));
 if(req.method==='POST'&&part==='commands')return json(res,202,await desk.command(pool,projectId,body,identity.login||'local operator'));
 return json(res,405,{error:'Unsupported desk operation'});
}
module.exports={handle,stream};

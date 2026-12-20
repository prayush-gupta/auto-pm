const {fetch}=require('./http-client.cjs');
const {AsyncLocalStorage}=require('node:async_hooks');
const {createHash,randomBytes}=require('node:crypto');
const context=new AsyncLocalStorage();
const diagnostics=require('node:diagnostics_channel');
const hex=(text,n)=>createHash('sha256').update(text).digest('hex').slice(0,n);
const projectRoot=id=>hex('autopm.project:'+id,16);
const projectTrace=id=>id?.replaceAll('-','');
let pool;
let endpoint;

function rowSpan(row){
  const meta={...row.metadata};
  const {trace,span,parent,start,end,failed,...tags}=meta;
  const project=row.project;
  const key=row.source+':'+(row.source_key||row.id);
  const traceId=trace||projectTrace(project)||hex('trace:'+key,32);
  const root=project&&row.source==='workspace'&&row.action==='Started intake chat';
  const spanId=root?projectRoot(project):span||hex(key,16);
  const t=new Date(row.at).getTime();
  const attrs={'autopm.source':row.source,'autopm.event_id':key,...tags};
  if(project)attrs['autopm.project_id']=project;
  return {traceId,spanId,...(!root&&(parent||project)?{parentSpanId:parent||projectRoot(project)}:{}),
    name:row.action,kind:1,startTimeUnixNano:String(BigInt(start??t)*1000000n),
    endTimeUnixNano:String(BigInt(end??t)*1000000n+1n),
    attributes:Object.entries(attrs).filter(([,v])=>v!=null).map(([key,v])=>({key,value:
      Number.isSafeInteger(v)?{intValue:String(v)}:{stringValue:String(v)}})),
    status:{code:failed||Number(tags['http.response.status_code'])>=400||row.action==='Operation stopped'?2:1}};
}

async function flush(){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const lock=await db.query("SELECT pg_try_advisory_xact_lock(hashtext('autopm.trace_outbox')) AS acquired");
    const {rows}=lock.rows[0].acquired?
      await db.query('SELECT * FROM pm_workspace.trace_outbox ORDER BY id LIMIT 256'):{rows:[]};
    if(rows.length){
      const groups=Map.groupBy(rows,r=>r.source==='journey'?'autopm-journey':'autopm-workspace');
      const resourceSpans=Array.from(groups,([name,items])=>({
        resource:{attributes:[{key:'service.name',value:{stringValue:name}}]},
        scopeSpans:[{scope:{name:'autopm.journey'},spans:items.map(rowSpan)}]}));
      const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({resourceSpans})});
      if(!r.ok)throw Error('OTLP HTTP '+r.status);
      const ack=await r.json();
      if(Number(ack.partialSuccess?.rejectedSpans)>0)throw Error('OTLP rejected spans');
      await db.query('DELETE FROM pm_workspace.trace_outbox WHERE id=ANY($1::bigint[])',[rows.map(r=>r.id)]);
    }
    await db.query('COMMIT');
    return rows.length;
  }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}
function start(db){
  const target=process.env.OTEL_EXPORTER_OTLP_ENDPOINT??'http://host.docker.internal:4418';
  if(!target)return;
  pool=db;endpoint=target.replace(/\/$/,'')+'/v1/traces';
  const network=new WeakMap();
  diagnostics.channel('undici:request:create').subscribe(({request})=>{
    if(request.origin+request.path===endpoint)return;
    const current=context.getStore();
    network.set(request,{scope:{trace:current?.trace||randomBytes(16).toString('hex'),
      project:current?.project,span:randomBytes(8).toString('hex'),parent:current?.span},start:Date.now()});
  });
  function finish(request,status){
    const entry=network.get(request);
    if(!entry)return;
    network.delete(request);
    void write('HTTP '+request.method,entry.scope,entry.start,Date.now(),
      {'http.request.method':request.method,'http.response.status_code':status},!status||status>=400);
  }
  diagnostics.channel('undici:request:headers').subscribe(({request,response})=>finish(request,response.statusCode));
  diagnostics.channel('undici:request:error').subscribe(({request})=>finish(request,0));
  let warned=false;
  async function loop(){
    let delay=1500;
    try{if(await flush()===256)delay=20;warned=false}
    catch(e){if(!warned)console.warn('Journey trace export pending:',e.code||e.message);warned=true;delay=5000}
    setTimeout(loop,delay).unref();
  }
  void loop();
}
async function write(name,scope,start,end,tags,failed){
  if(!pool)return;
  try{
    await pool.query("INSERT INTO pm_workspace.trace_outbox(source,action,project,metadata) VALUES('operation',$1,$2,$3)",
      [name,scope.project||null,{...tags,trace:scope.trace,span:scope.span,parent:scope.parent,start,end,failed}]);
  }catch(e){console.warn('Could not journal telemetry:',e.code||e.name)}
}
function forProject(id,fn){
  if(!id||context.getStore()?.project===id)return fn();
  return context.run({trace:projectTrace(id),span:projectRoot(id),project:id},fn);
}
function withParent(value,fn){
  const match=typeof value==='string'&&/^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(value);
  if(!match||/^0+$/.test(match[1])||/^0+$/.test(match[2]))return fn();
  return context.run({...context.getStore(),trace:match[1],span:match[2]},fn);
}
async function timed(name,tags,fn){
  if(!pool)return fn();
  const current=context.getStore();
  const scope={project:current?.project,trace:current?.trace||randomBytes(16).toString('hex'),
    span:randomBytes(8).toString('hex'),parent:current?.span};
  const start=Date.now();
  let failed=false;
  try{return await context.run(scope,fn)}catch(e){failed=true;throw e}
  finally{await write(name,scope,start,Date.now(),tags,failed)}
}
function headers(){
  const s=context.getStore();
  return s?{traceparent:'00-'+s.trace+'-'+s.span+'-01'}:{};
}
function diagnostic(level,event){
  console[level](JSON.stringify(event));
  const tags={};
  for(const key of ['phase','attempt','characters','elapsedMs','sources','httpStatus']){
    if(event[key]!=null)tags['autopm.'+key]=event[key];
  }
  return timed(event.event,tags,async()=>{});
}
module.exports={projectId:()=>context.getStore()?.project,start,forProject,withParent,timed,headers,rowSpan,diagnostic};

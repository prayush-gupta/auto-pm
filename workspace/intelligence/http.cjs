'use strict';
function createHandler({service,origin,resolveContext}){
 const base='/api/intelligence';
 return async function handle(req,res,providedContext){
  const url=new URL(req.url,origin);if(!url.pathname.startsWith(base+'/')&&url.pathname!==base)return false;
  const json=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
  try{
   const context=providedContext||await resolveContext(req);if(!context){json(401,{error:'Sign in required'});return true;}
   let body={};if(req.method==='POST'){
    if(req.headers.origin!==origin||req.headers['content-type']?.split(';')[0]!=='application/json'){json(403,{error:'Same-origin JSON required'});return true;}
    const buffers=[];let bytes=0;for await(const c of req){bytes+=c.length;if(bytes>65536)throw Error('Request too large');buffers.push(c);}body=JSON.parse(Buffer.concat(buffers).toString('utf8')||'{}');
    if(!body||typeof body!=='object'||Array.isArray(body))throw Error('JSON object required');
   }
   const route=url.pathname.slice(base.length)||'/';
   if(req.method==='GET'){
    if(route==='/projects'){json(200,{projects:await service.projects(context),scope:'Your accessible portfolio'});return true;}
    if(route==='/features'){json(200,await service.features(context));return true;}
    if(route==='/health'){json(200,await service.health(context));return true;}
    if(route==='/sources'){json(200,await service.sourceList(context,url.searchParams.get('projectId'),{configuration:url.searchParams.get('configuration')==='1'}));return true;}
    if(route==='/jobs'){json(200,await service.jobs(context,url.searchParams.get('projectId')));return true;}
    if(route==='/bindings'){json(200,await service.availableBindings(context,url.searchParams.get('projectId')));return true;}
    if(route==='/history'){json(200,await service.history(context,Object.fromEntries(url.searchParams)));return true;}
    if(route==='/events'){json(200,await service.events(context,url.searchParams.get('projectId')));return true;}
    if(route==='/overview'){json(200,await service.overview(context,url.searchParams.get('projectId')));return true;}
    if(route==='/changes'){json(200,await service.changes(context,url.searchParams.get('projectId')));return true;}
    if(route==='/traceability'){json(200,await service.traceability(context,url.searchParams.get('projectId')));return true;}
   }
   if(req.method==='POST'){
    if(route==='/discrepancies'){const controller=new AbortController();res.once('close',()=>controller.abort());json(200,await service.discrepancies(context,{...body,signal:controller.signal}));return true;}
    if(route==='/search'||route==='/agent'){json(200,await service.search(context,body));return true;}
    if(route==='/structured'){json(200,await service.structured(context,body));return true;}
    if(route==='/suggest'){const result=await service.search(context,{...body,limit:5,mode:'keyword'});json(200,{suggestions:result.results.map(r=>({title:r.title,projectId:r.projectId,url:r.url})),count:result.count});return true;}
    if(route==='/ask'){json(200,await service.ask(context,body));return true;}
    if(route==='/ask/stream'){
     const controller=new AbortController();res.once('close',()=>controller.abort());
     let activeRefs=[];
     const send=async(kind,value)=>{if(controller.signal.aborted)return;if(kind!=='token'&&activeRefs.length&&!await service.evidence(context,activeRefs))throw Error('Evidence access revoked');if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no'});res.write('event: '+kind+'\ndata: '+JSON.stringify(value)+'\n\n');};
     const result=await service.ask(context,{...body,signal:controller.signal,onEvidence:refs=>{activeRefs=refs;},onToken:token=>send('token',{token})});
     await send('answer',result);res.end();return true;
    }
    if(route==='/sources'){json(201,await service.register(context,body));return true;}
    if(route==='/feature-access'){json(200,await service.configureFeature(context,body));return true;}
    if(route==='/source-settings'){json(200,await service.configureSource(context,body));return true;}
    if(route==='/backfill'){json(202,await service.backfill(context));return true;}
    if(route==='/sync'){json(202,await service.enqueue(context,body));return true;}
    if(route==='/retry'){json(202,await service.retry(context,body));return true;}
    if(route==='/schedule'){json(202,await service.schedule(context));return true;}
   }
   json(404,{error:'Unknown intelligence operation'});return true;
  }catch(error){
   if(res.headersSent){res.write('event: unavailable\ndata: {"error":"Answer interrupted; refresh your accessible scope"}\n\n');res.end();}
   else json(error.code==='IAM_DENIED'?403:503,{error:error.code==='IAM_DENIED'?'Access denied':'Project intelligence is unavailable. Retry shortly.'});return true;
  }
 };
}
module.exports={createHandler};

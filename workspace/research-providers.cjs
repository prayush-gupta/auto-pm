'use strict';
// Transport ports for qualification. Credentials stay in the injected client.
function gemini(interactions){
 return {
  submit:query=>interactions.create({agent:'deep-research-preview-04-2026',input:query,background:true}),
  poll:id=>interactions.get(id)
 };
}
async function advance(job,provider,commit){
 if(job.status==='ready'){
  // commit must compare-and-swap the prior version before returning.
  await commit({status:'submitting'});
  const result=await provider.submit(job.publicQuery);
  if(!result?.id)throw Error('Submission outcome unknown');
  return commit({status:'pending',providerId:result.id});
 }
 if(job.status!=='pending'||!job.providerId)return;
 const result=await provider.poll(job.providerId);
 if(result.id!==job.providerId)throw Error('Unexpected investigation');
 if(['completed','failed','cancelled'].includes(result.status))
  return commit({status:result.status,providerId:job.providerId,usage:result.usage,outputs:result.outputs});
}
async function tavily(fetch,key,query,signal){
 const response=await fetch('https://api.tavily.com/search',{method:'POST',redirect:'error',signal,
  headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
  body:JSON.stringify({query,search_depth:'basic',max_results:8,include_answer:false})});
 if(!response.ok)throw Object.assign(Error('Search unavailable'),{status:response.status});
 const {results}=await response.json();
 if(!Array.isArray(results))throw Error('Malformed results');
 return results.slice(0,8).map(({title,url,content})=>({title,url,body:content}));
}
module.exports={gemini,advance,tavily};

const {ok,fail}=require('./integrations/tracking-docs/common.cjs');
function adapter(name,managed){
 const operations=['probe','validateResource','investigate',...(managed?['progress','cancel']:[])];
 return {descriptor:{id:'research.'+name,label:managed?'Gemini Deep Research':'Tavily',edition:managed?'Interactions preview':'Basic Search',
  dimension:'research',transport:'http',fields:[{name:'token',type:'password',label:'API key',secret:true,required:true}],
  operations,capabilities:{managed,asynchronous:managed,cancel:managed,usage:true}},
  async perform(operation,input,{request}){
   try{
    if(operation==='probe'){
     await request({method:'GET',path:managed?'/v1beta/models':'/usage'});
     return ok({authenticated:true});
    }
    if(operation==='validateResource')return ok({managed});
    if(!managed){
     const data=await request({method:'POST',path:'/search',body:{query:input.query,search_depth:'basic',
      max_results:8,include_usage:true,include_domains:input.preferred,exclude_domains:input.excluded}});
     if(!Array.isArray(data.results))return fail('INVALID_RESPONSE','No result list.');
     return ok({results:data.results.slice(0,8).map(({title,url,content})=>({title,url,body:content})),
      credits:Number.isFinite(data.usage?.credits)?data.usage.credits:null});
    }
    const path='/v1beta/interactions';
    if(operation!=='investigate'&&!/^[a-zA-Z0-9_=-]{1,500}$/.test(input.id||''))return fail('INVALID_ID','Invalid interaction.');
    const data=await request(operation==='investigate'?{method:'POST',path,body:{
     agent:'deep-research-preview-04-2026',input:input.query,background:true}}:
     {method:operation==='cancel'?'POST':'GET',path:path+'/'+input.id+(operation==='cancel'?'/cancel':'')});
    if(!data?.id||input.id&&data.id!==input.id)return fail('UNKNOWN','Confirm provider status.');
    const parts=data.steps?.filter(step=>step.type==='model_output').at(-1)?.content||data.outputs||[];
    return ok({id:data.id,status:data.status,usage:Object.fromEntries(Object.entries(data.usage||{}).filter(([key,n])=>/^[a-z_]+$/.test(key)&&Number.isFinite(n))),
     parts:data.status==='completed'?parts.filter(p=>p.type==='text').slice(0,10).map(p=>({text:p.text?.slice(0,16000),
      citations:(p.annotations||[]).filter(a=>a.type==='url_citation'&&typeof a.url==='string')
       .slice(0,30).map(({url,start_index,end_index})=>({url,start_index,end_index}))})):[]});
   }catch(e){
    return fail(e.status===429?'RATE_LIMIT':'UNKNOWN',e.status===429?'Rate limited.':'Provider response unavailable.',true);
   }
  }};
}
module.exports.bundle={contractVersion:1,adapters:[adapter('tavily',false),adapter('gemini',true)]};

'use strict';

const setupLink='#settings/tool-setup';
const tool=(id,name,description,dependencies=[],options={})=>({
 id,name,description,dependencies,core:false,recommended:true,defaultMode:'self_host',
 supportedModes:['self_host','connect'],connectionSettingsUrl:null,...options
});
const internal={core:true,supportedModes:['self_host']};
const tools=[
 tool('postgres','PostgreSQL','Auto-PM data and installation state.',[],internal),
 tool('workspace','Auto-PM Workspace','Native accounts, planning and application API.',['postgres'],internal),
 tool('control','Installer','Fixed service installation and discovery.',['workspace'],internal),
 tool('n8n','n8n','Workflow automation. Native account and API verification; Project workflow commissioning remains separate.'),
 tool('openproject','OpenProject','Project and work package tracking. Includes its own PostgreSQL service.'),
 tool('outline-db','Outline PostgreSQL','Document database.',[],internal),
 tool('outline-cache','Outline Redis','Document collaboration and cache.',[],internal),
 tool('outline','Outline','Documentation with persistent local file storage and local Dex authentication.',['outline-db','outline-cache']),
 tool('ollama','Ollama','Local chat, coding and embedding models.'),
 tool('runner','Python Runner and OpenCode','Installed Python and OpenCode dependencies. Project repositories, HTTPS execution authority, executor, human approvals and QA remain separately required.',['ollama']),
 tool('ddgs','DDGS','Search transport used by research.',[],{supportedModes:['self_host']}),
 tool('degoog','DeGoog','Complementary search provider.',[],{supportedModes:['self_host']}),
 tool('indexer','Auto-RAG indexer','Local retrieval and indexing.',['ollama','ddgs','degoog']),
 tool('github','GitHub','External repository connection.',[],{recommended:false,defaultMode:'connect',supportedModes:['connect']}),
 tool('reporting','Reporting engine','Optional reporting companion.',[],{recommended:false,defaultMode:'connect',supportedModes:['connect']}),
 tool('design','Design and visual QA','Optional design tools and separately governed QA executor.',[],{recommended:false,defaultMode:'connect',supportedModes:['connect']}),
 tool('observability','Observability','Optional OpenTelemetry, Langfuse and SigNoz services.',[],{recommended:false,defaultMode:'connect',supportedModes:['connect']})
];
const byId=new Map(tools.map(entry=>[entry.id,entry]));
const builtIn=new Set(['postgres','workspace','control']);
const managed=new Set(['n8n','openproject','outline-db','outline-cache','outline','ollama','runner','ddgs','degoog','indexer']);
const defaults=tools.filter(entry=>entry.recommended&&!entry.core).map(({id})=>({toolId:id,mode:'self_host',connectionId:null}));

function scope(rootIds){
 if(!Array.isArray(rootIds)||!rootIds.length||rootIds.some(id=>!managed.has(id)||byId.get(id).core))return null;
 const ids=new Set(rootIds);
 for(const id of ids)for(const dependency of byId.get(id).dependencies)ids.add(dependency);
 return ids;
}

function plan(selections,models,rootIds){
 const roots=rootIds?selections.filter(item=>rootIds.includes(item.toolId)):selections;
 if(rootIds&&!rootIds.includes('ollama')){
  models=roots.some(item=>item.toolId==='indexer'&&item.mode==='self_host')?
   models.filter(item=>item.role==='embedding'):[];
 }
 const steps=new Map();
 const choices=new Map(selections.map(selection=>[selection.toolId,selection]));
 function add(selection){
  const {toolId,mode}=selection;
  if(builtIn.has(toolId)||steps.has(toolId))return;
  if(mode==='self_host'){
   for(const id of byId.get(toolId).dependencies)add(choices.get(id)||{toolId:id,mode:'self_host'});
  }
  steps.set(toolId,{id:toolId,...selection,status:'queued',progressPercent:null});
 }
 roots.filter(selection=>selection.toolId!=='indexer').forEach(add);
 const modelSteps=models.map((selection,index)=>({
  ...selection,id:'model-'+index,mode:choices.get('ollama').mode,status:'queued',progressPercent:null
 }));
 if(roots.some(item=>item.toolId==='indexer'))add(choices.get('indexer'));
 const services=[...steps.values()].filter(step=>step.toolId!=='indexer');
 return [...services,...modelSteps,...(steps.has('indexer')?[steps.get('indexer')]:[])];
}

for(const entry of tools){
 if(['n8n','openproject','outline'].includes(entry.id))entry.commissioning={kind:'native_api_key',url:{n8n:'http://127.0.0.1:18783',openproject:'http://127.0.0.1:18781',outline:'http://127.0.0.1:18782'}[entry.id],bootstrapCredentials:entry.id!=='n8n'};
}
module.exports={tools,byId,builtIn,managed,defaults,plan,scope,setupLink};

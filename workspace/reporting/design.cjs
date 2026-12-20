'use strict';
const crypto=require('node:crypto');
const forbidden=/javascript:|data:|https?:\/\/|<\/?(?:script|iframe|img|svg)|\b(?:password|credential|access_token)\b/i;
function validate(value){
 if(!value||value.engine!=='superset'||value.engineVersion!=='6.1.0'||value.schemaVersion!==1||typeof value.title!=='string'||value.title.length>160||!Array.isArray(value.charts)||!value.layout||typeof value.layout!=='object')throw Error('Unsupported engine design');
 if(Buffer.byteLength(JSON.stringify(value))>2000000)throw Error('Design exceeds supported size');
 function scan(v,key=''){
  if(/^(?:sql|sqlExpression|where|having|javascript|js_tooltip|query_context|results|data|screenshot|password|token|connection|database)$/i.test(key)&&v!==null&&v!==''&&v!==undefined)throw Error('Executable expressions, connections and result data are not portable report design');
  if(key==='expressionType'&&v==='SQL')throw Error('SQL expressions are not portable reporting operations');
  if(typeof v==='string'&&forbidden.test(v))throw Error('External or executable content is not allowed in report designs');
  if(Array.isArray(v))v.forEach(x=>scan(x));else if(v&&typeof v==='object')for(const [k,x]of Object.entries(v)){if(['__proto__','constructor','prototype'].includes(k))throw Error('Invalid design key');scan(x,k);}
 }
 scan(value);
 for(const c of value.charts)if(typeof c.key!=='string'||typeof c.name!=='string'||typeof c.viz_type!=='string'||!c.params||typeof c.params!=='object')throw Error('Malformed chart definition');
 return structuredClone(value);
}
function portable(design){
 const d=validate(design);
 for(const c of d.charts){for(const key of ['datasource','datasource_id','datasource_type','slice_id','dashboardId','adhoc_filters','filters','extra_filters','time_range','url_params','native_filters','dashboard_id','extra_form_data','custom_form_data','where','having'])delete c.params[key];}
 // Native filter defaults may contain source row identities. Rebuild filters in destination UI.
 if(Array.isArray(d.metadata.native_filter_configuration))for(const filter of d.metadata.native_filter_configuration){delete filter.defaultDataMask;delete filter.dataMask;for(const target of filter.targets||[])delete target.datasetId;}delete d.metadata.chart_configuration;delete d.metadata.filter_scopes;delete d.metadata.default_filters;
 return d;
}
function items(design){return [...design.charts.map(c=>({key:c.key,name:c.name,kind:c.viz_type==='table'?'table':c.viz_type.startsWith('big_number')?'kpi':'chart'})),...Object.entries(design.layout).filter(([,n])=>n?.type==='MARKDOWN').map(([key,n])=>({key,name:String(n.meta?.code||'Text').slice(0,60),kind:'text'}))];}
const layouts=['full','two-column','kpi-summary','commentary','continuation'];
function validatePlan(plan,design){
 if(!plan||plan.version!==1||!['light','dark'].includes(plan.theme)||!Array.isArray(plan.slides)||plan.slides.length>500)throw Error('Invalid slide plan');
 const keys=new Set(items(design).map(c=>c.key));
 const ids=new Set();for(const s of plan.slides){
  if(typeof s.id!=='string'||ids.has(s.id)||!layouts.includes(s.layout)||!Array.isArray(s.items)||s.items.length>6||s.items.some(i=>!keys.has(i))||typeof s.commentary!=='string'||s.commentary.length>4000||forbidden.test(s.commentary))throw Error('Invalid or removed slide item; resolve the plan before saving');
  if(s.layout==='two-column'&&s.items.length>2||['full','commentary','continuation'].includes(s.layout)&&s.items.length>1)throw Error('Split visual items into compatible slides');
  ids.add(s.id);
 }
 return structuredClone(plan);
}
function propose(design){
 const slides=[];let kpis=[];
 const flush=()=>{if(kpis.length){slides.push({id:crypto.randomUUID(),layout:'kpi-summary',items:kpis,commentary:'',included:true});kpis=[];}};
 for(const item of items(design)){
  if(item.kind==='kpi'){kpis.push(item.key);if(kpis.length===4)flush();}
  else{flush();slides.push({id:crypto.randomUUID(),layout:item.kind==='table'?'continuation':'full',items:[item.key],commentary:'',included:true});}
 }flush();return {version:1,theme:'light',slides};
}
function rebindPlan(plan,mapping){return {...plan,slides:plan.slides.map(s=>({...s,items:s.items.map(id=>String(mapping[id]??id))}))};}
module.exports={validate,portable,validatePlan,propose,rebindPlan,layouts,items};

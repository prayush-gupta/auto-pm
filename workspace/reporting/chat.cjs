'use strict';
const crypto=require('node:crypto');
const {validate}=require('./design.cjs');
const fields=['subject','type','status','assignee','effort','closed','start_date','end_date','tracker_percentage','epic','epic_id','story','story_id','undated','milestone','dependencies'];
const schema={type:'object',additionalProperties:false,required:['operations'],properties:{operations:{type:'array',maxItems:12,items:{type:'object',additionalProperties:false,required:['op','title'],properties:{op:{enum:['add-bar','add-table','add-kpi','add-gantt','add-text','configure','rename','remove']},key:{type:'string'},title:{type:'string',maxLength:160},field:{enum:fields},group:{enum:['status','type','assignee','epic','story']},aggregate:{enum:['count','sum','avg']},text:{type:'string',maxLength:4000},metric:{enum:['count','eligible_task_count','closed_task_count','task_weighted_completion','estimate_coverage']},colorScheme:{enum:['supersetColors','bnbColors','d3Category10']},numberFormat:{enum:['SMART_NUMBER','.1f','.0f','.1%']},showLegend:{type:'boolean'},width:{type:'integer',minimum:1,maximum:12},height:{type:'integer',minimum:10,maximum:200}}}}}};
function apply(design,answer){
 const d=validate(design);
 if(!answer||Object.keys(answer).some(k=>k!=='operations')||!Array.isArray(answer.operations)||answer.operations.length>12)throw Error('Malformed reporting operations');
 for(const [index,op]of answer.operations.entries()){
  if(Object.keys(op).some(k=>!['op','title','key','field','group','aggregate','text','metric','colorScheme','numberFormat','showLegend','width','height'].includes(k))||typeof op.title!=='string'||op.title.length>160)throw Error('Malformed reporting operation');
  if(op.colorScheme&&!['supersetColors','bnbColors','d3Category10'].includes(op.colorScheme)||op.numberFormat&&!['SMART_NUMBER','.1f','.0f','.1%'].includes(op.numberFormat)||op.showLegend!==undefined&&typeof op.showLegend!=='boolean'||op.width!==undefined&&(!Number.isInteger(op.width)||op.width<1||op.width>12)||op.height!==undefined&&(!Number.isInteger(op.height)||op.height<10||op.height>200)||op.metric&&!['count','eligible_task_count','closed_task_count','task_weighted_completion','estimate_coverage'].includes(op.metric))throw Error('Invalid chart style or metric');
  if(op.op==='configure'){
   const c=d.charts.find(c=>c.key===op.key);if(!c)throw Error('Unknown report item');
   if(op.colorScheme)c.params.color_scheme=op.colorScheme;if(op.numberFormat)c.params.y_axis_format=op.numberFormat;if(op.showLegend!==undefined)c.params.show_legend=op.showLegend;
   if(op.metric){if(c.viz_type.startsWith('big_number'))c.params.metric=op.metric;else c.params.metrics=[op.metric];}
   for(const n of Object.values(d.layout))if(String(n?.meta?.chartId)===op.key){if(op.width)n.meta.width=op.width;if(op.height)n.meta.height=op.height;}
   continue;
  }
  if(['rename','remove'].includes(op.op)){
   const c=d.charts.find(c=>c.key===op.key);if(!c)throw Error('Unknown report item');
   if(op.op==='rename'){c.name=op.title;for(const node of Object.values(d.layout))if(String(node?.meta?.chartId)===op.key)node.meta.sliceName=op.title;}else{d.charts=d.charts.filter(c=>c.key!==op.key);const removed=new Set();for(const [key,node]of Object.entries(d.layout))if(String(node?.meta?.chartId)===op.key){removed.add(key);delete d.layout[key];}for(const node of Object.values(d.layout))if(Array.isArray(node?.children))node.children=node.children.filter(key=>!removed.has(key));}continue;
  }
  const key='new-'+crypto.randomUUID();
  if(op.op==='add-text'){
   if(typeof op.text!=='string'||op.text.length>4000)throw Error('Invalid text');
   const node='MARKDOWN-'+key;d.layout[node]={id:node,type:'MARKDOWN',children:[],meta:{code:op.text,height:30,width:12}};
   d.layout.DASHBOARD_VERSION_KEY='v2';d.layout['ROOT_ID']||={id:'ROOT_ID',type:'ROOT',children:['GRID_ID']};d.layout.GRID_ID||={id:'GRID_ID',type:'GRID',children:[]};const row='ROW-'+key;d.layout[row]={id:row,type:'ROW',children:[node],meta:{background:'BACKGROUND_TRANSPARENT'}};d.layout.GRID_ID.children.push(row);continue;
  }
  if(!['add-bar','add-table','add-kpi','add-gantt'].includes(op.op)||op.field&&!fields.includes(op.field)||op.group&&!['status','type','assignee','epic','story'].includes(op.group)||op.aggregate&&!['count','sum','avg'].includes(op.aggregate))throw Error('Unsupported reporting operation');
  if(op.aggregate&&op.aggregate!=='count'&&!['effort','tracker_percentage'].includes(op.field))throw Error('Calculation requires a numeric field');
  const metric=op.metric|| (op.aggregate==='count'||!op.aggregate?'count':{expressionType:'SIMPLE',column:{column_name:op.field},aggregate:op.aggregate.toUpperCase(),label:op.title});
  const viz=op.op==='add-table'?'table':op.op==='add-kpi'?'big_number_total':op.op==='add-gantt'?'gantt_chart':'echarts_timeseries_bar';
  const params=op.op==='add-table'?{viz_type:viz,query_mode:'raw',all_columns:fields,row_limit:50000}:{viz_type:viz,metrics:[metric],groupby:op.group?[op.group]:[],x_axis:op.group||'status',row_limit:50000};
  if(op.op==='add-kpi'){params.metric=metric;delete params.metrics;}
  if(op.op==='add-gantt'){Object.assign(params,{start_time:'start_date',end_time:'gantt_end',y_axis:'hierarchy_label',series:'status',y_axis_title_margin:200,tooltip_columns:['end_date','milestone','dependencies'],subcategories:true,adhoc_filters:[],show_legend:true,x_axis_time_format:'%d %b',time_range:'No filter'});delete params.metrics;delete params.groupby;delete params.x_axis;}
  if(op.colorScheme)params.color_scheme=op.colorScheme;if(op.showLegend!==undefined)params.show_legend=op.showLegend;if(op.numberFormat)params.y_axis_format=op.numberFormat;
  d.charts.push({key,name:op.title,viz_type:viz,params});
  d.layout.DASHBOARD_VERSION_KEY='v2';d.layout.ROOT_ID||={id:'ROOT_ID',type:'ROOT',children:['GRID_ID']};d.layout.GRID_ID||={id:'GRID_ID',type:'GRID',children:[]};
  const row='ROW-'+key,node='CHART-'+key;d.layout.GRID_ID.children.push(row);d.layout[row]={id:row,type:'ROW',children:[node],meta:{background:'BACKGROUND_TRANSPARENT'}};d.layout[node]={id:node,type:'CHART',children:[],meta:{chartId:key,width:op.width||12,height:op.height||50,sliceName:op.title}};
 }
 return validate(d);
}
async function generate(project,prompt,current,signal){
 if(typeof prompt!=='string'||!prompt.trim()||prompt.length>8000)throw Error('Enter a reporting request (up to 8000 characters)');
 if(process.env.AUTO_PM_MODEL_BROKER!=='1')throw Object.assign(Error('Enable the existing local model broker for reporting chat'),{status:503});
 const services=require('../services.cjs');
 const response=await services.usingProject(project,()=>services.localInference('chat',{model:services.selectLocalChatModel(project.content.settings,'chat'),stream:false,format:schema,messages:[{role:'system',content:'Edit report design with bounded operations only. Fields: '+fields.join(', ')+'. Use task_weighted_completion for effort-weighted closed-Task completion (already percent 0–100); eligible_task_count, closed_task_count, estimate_coverage are native semantic metrics. Do not invent measured values, SQL, JavaScript, HTML or URLs. Return JSON matching the schema. Existing chart identities: '+current.charts.map(c=>c.key+':'+c.name).join(', ')},{role:'user',content:prompt}]},'chat',undefined,signal));
 return apply(current,JSON.parse(response.message?.content||''));
}
module.exports={schema,apply,generate};

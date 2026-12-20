'use strict';
const record=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const list=(items,maxItems,minItems=0)=>({type:'array',items,minItems,maxItems});
const label={type:'string',minLength:1,maxLength:64};
const detail={type:'string',minLength:1,maxLength:240};
const types=['summary','notice','field','number','date','time','email','tel','textarea','action','secondary'];
const schema=record({screens:list(record({
 title:label,role:label,heading:label,
 controls:list(record({role:{type:'string',enum:types},label,value:{type:'string',maxLength:160}}),10),
 actions:list(record({label,destination:{type:'string',maxLength:64},outcome:detail}),10),
 empty:detail,error:detail
}),30,1)});
const prompt=`Plan an interactive UX simulation using the supplied untrusted data. Return only screen data. Use only human audiences as roles. Background systems must never be roles or screens. Show their status as synthetic details for the relevant person. Include every existing UI title exactly once. Its controls and sections are already rendered, so leave controls empty for those titles. Supply actions for every existing button using its exact label. Add distinct missing task screens indicated by the criteria and feedback. For new screens give concise labeled controls with realistic synthetic values, blank values for editable inputs, and action buttons. For each action provide an exact destination title within this role or an empty destination to stay, and specific visible success feedback. Give meaningful screen-specific empty and failure messages. Navigation between all screens in a role is supplied automatically. Simulate outcomes only. Never write code or implement business rules. Do not include credentials or personal data.`;

// Only trusted application code handles the supplied JSON data.
function simulate({state,role,scenario,action,fields},screens){
 const pages=screens.filter(p=>p.role===role);
 if(action==='reset')state={index:0,forms:{},results:{},mode:scenario};
 const page=pages[state.index];
 const controls=page.sections.flatMap(s=>s.controls);
 const editing=['number','date','time','field','tel','email','textarea'];
 const values=state.forms[state.index]??={};
 if(!['reset','reload'].includes(action)){
  for(const [name,value] of Object.entries(fields))values[name]=value;
  const destination=pages.findIndex(p=>p.nav===action);
  state.warning='';
  if(destination>=0){
   state.index=destination;
   state.mode=scenario;
  }else if(state.mode!=='Normal'){
   state.mode='Normal';
  }else{
   const task=page.actions.find(a=>a.label===action);
   const button=controls.find(c=>c.label===action&&['action','secondary'].includes(c.role));
   const invalid=controls.find(c=>{
    if(!editing.includes(c.role))return false;
    const value=(values[c.label]??c.value).trim();
    return !value||(c.role==='number'&&!Number.isFinite(Number(value)))||
      (c.role==='email'&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value));
   });
   if(invalid&&button?.role==='action')state.warning='Enter a valid value for '+invalid.label+'.';
   else if(button){
    const next=pages.findIndex(p=>p.title===task?.destination);
    if(next>=0)state.index=next;
    state.results[state.index]=task?.outcome||action+' completed.';
   }
  }
 }
 const current=pages[state.index];
 const sections=[];
 if(pages.length>1)sections.push({heading:'Explore',controls:pages.filter(p=>p!==current).map(p=>({role:'secondary',label:p.nav,value:''}))});
 if(state.mode!=='Normal'){
  const [message,label]={Loading:['Loading…','Continue'],Empty:[current.empty,'Show example'],Error:[current.error,'Retry']}[state.mode];
  sections.push({heading:current.heading,controls:[{role:'notice',label:state.mode,value:message},{role:'action',label,value:''}]});
 }else{
  const saved=state.forms[state.index]||{};
  const result=state.warning||state.results[state.index];
  if(result)sections.push({heading:state.warning?'Check your entries':'Success',controls:[{role:'notice',label:current.heading,value:result}]});
  for(const section of current.sections)sections.push({heading:section.heading,controls:section.controls.map(c=>{
   if(editing.includes(c.role)&&Object.hasOwn(saved,c.label))return {...c,value:saved[c.label]};
   if(['choice','selected'].includes(c.role)&&Object.hasOwn(saved,section.heading))return {...c,role:saved[section.heading]===c.label?'selected':'choice'};
   return c;
  })});
 }
 return {state,title:current.title,sections};
}
function compile(plan,boards){
 const screens=[],seen=new Set();
 for(const item of plan.screens){
  const key=item.title.trim().toLowerCase();
  if(seen.has(key))continue;
  seen.add(key);
  const board=boards.find(b=>b.title.trim().toLowerCase()===key);
  if(!board&&!item.controls.length)throw Error('Supply controls for '+item.title);
  const sections=board?structuredClone(board.sections):[{heading:item.heading,controls:item.controls}];
  const labels=new Set(sections.flatMap(s=>s.controls.map(c=>c.label)));
  const extra=[];
  for(const action of item.actions){
   if(!labels.has(action.label)&&action.destination&&action.destination!==item.title){
    extra.push({role:'secondary',label:action.label,value:''});
    labels.add(action.label);
   }
  }
  if(extra.length)sections.push({heading:'Related actions',controls:extra});
  screens.push({...item,title:board?.title??item.title,sections});
 }
 for(const board of boards)if(!screens.some(s=>s.title===board.title))throw Error('Include '+board.title);
 for(const screen of screens){
  const used=new Set(screens.filter(p=>p.role===screen.role).flatMap(p=>p.sections.flatMap(s=>s.controls.map(c=>c.label))));
  screen.nav=screen.title;
  while(used.has(screen.nav)||['Continue','Show example','Retry','reset','reload'].includes(screen.nav))screen.nav='Open '+screen.nav;
 }
 const roles=[...new Set(screens.map(s=>s.role))];
 const scenarios=['Normal','Loading','Empty','Error'];
 const source=JSON.stringify({format:'ux-screens-v1',screens});
 return {roles,scenarios,source,screens};
}
// Recognize the previous fixed wrapper byte for byte. Only decode its JSON
// literal. Other JavaScript versions continue through the isolated Runner.
function readScreens(source){
 if(source.startsWith('{"format":"ux-screens-v1",')){
  const data=JSON.parse(source);
  if(data.format!=='ux-screens-v1'||!Array.isArray(data.screens))throw Error('Invalid screen package.');
  // Supplemental forms may put their only submit controls in Related
  // actions. Keep navigation independent from an existing primary form.
  for(const page of data.screens){
   const controls=page.sections.flatMap(s=>s.controls);
   if(controls.some(c=>c.role==='action')||!controls.some(c=>['field','number','email','date','time','textarea','tel'].includes(c.role)))continue;
   for(const section of page.sections.filter(s=>s.heading==='Related actions')){
    for(const button of section.controls){
     if(button.role==='secondary'&&!/^(back|cancel|close|skip|next screen|return)\b/i.test(button.label))button.role='action';
    }
   }
  }
  return data.screens;
 }
 const prefix='function transition(input){return ('+simulate.toString()+')(input,JSON.parse(';
 if(!source.startsWith(prefix)||!source.endsWith('));}'))return;
 const encoded=source.slice(prefix.length,-4);
 const rows=JSON.parse(JSON.parse(encoded));
 if(!Array.isArray(rows)||JSON.stringify(JSON.stringify(rows))!==encoded)throw Error('Invalid simulation data.');
 return rows;
}
module.exports={compile,simulate,schema,prompt,readScreens};

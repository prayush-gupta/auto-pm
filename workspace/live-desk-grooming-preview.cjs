// Render only completed, explicitly public grooming fields from an unfinished
// JSON object. Never forward the raw JSON or arbitrary keys to the activity feed.
const labels={title:'Title',summary:'Summary',scope:'Scope',success_outcomes:'Success outcomes',open_questions:'Open questions',business_rationale:'Rationale',acceptance_criteria:'Acceptance criteria',dependencies:'Dependencies',technical_considerations:'Technical considerations',ambiguities:'Open questions',risks:'Risks',readiness_reason:'Readiness',category:'Category',recommended_priority:'Priority',response:'Proposed response',rationale:'Rationale',uncertainties:'Uncertainties'};
const recordLists=new Set(['tasks','results','questions','answers','blocking_questions']);
const heading=key=>{const text=key.replaceAll('_',' ');return text[0].toUpperCase()+text.slice(1);};
// Decode whitespace only; source markup remains text and cannot become HTML.
const readable=text=>text.replace(/&#(?:x(?:20|a0)|(?:32|160));|&nbsp;/gi,' ');
function renderRecord(key,value){
 if(!value||typeof value!=='object'||Array.isArray(value))return '';
 if(key==='tasks')return ['title','objective','implementation_steps','interfaces','data_rules','security_considerations','test_cases','definition_of_done','blockers'].map(k=>{const v=value[k],text=typeof v==='string'?v:Array.isArray(v)?v.filter(x=>typeof x==='string').map(x=>'- '+x).join('\n'):'';return text?heading(k)+':\n'+readable(text):'';}).filter(Boolean).join('\n\n');
 return ['question','response','classification','justification','gap','uncertainties'].map(k=>{const v=value[k],text=typeof v==='string'?v:Array.isArray(v)?v.filter(x=>typeof x==='string').join('\n'):'';return text?heading(k)+': '+readable(text):'';}).filter(Boolean).join('\n');
}
function render(key,value){
 if(key==='user_story'&&value&&typeof value==='object')return ['as_a','i_want','so_that'].map(k=>typeof value[k]==='string'?readable(value[k]):'').filter(Boolean).join(' · ');
 // Question records are emitted as each complete record arrives, before the
 // complete array. Do not duplicate them when the array closes.
 if(key==='blocking_questions')return '';
 if(!Object.hasOwn(labels,key))return '';
 const text=typeof value==='string'?value:Array.isArray(value)?value.filter(v=>typeof v==='string').map(v=>'- '+v).join('\n'):'';
 return text?labels[key]+':\n'+readable(text):'';
}
function preview(content){
 // A reasoning preamble is not a verified structured response. Explicit closing
 // tags establish the final-response boundary for templates that include one.
 const close=content.lastIndexOf('</think>');
 if(close>=0)content=content.slice(close+8);
 const text=content.trimStart();if(!text.startsWith('{'))return '';
 let depth=1,quoted=false,escape=false,start=1,result='',arrayKey=null,recordStart=-1;
 const seen=new Set();
 for(let i=1;i<text.length;i++){
  const ch=text[i];
  if(quoted){if(escape)escape=false;else if(ch==='\\')escape=true;else if(ch==='"')quoted=false;continue;}
  if(ch==='"'){quoted=true;continue;}
  if(ch==='['&&depth===1){const key=text.slice(start,i).match(/^\s*"(tasks|results|questions|answers|blocking_questions)"\s*:\s*$/)?.[1];arrayKey=key&&recordLists.has(key)&&!seen.has(key)?key:null;}
  if(ch==='{'&&depth===2&&arrayKey)recordStart=i;
  if(ch==='{'||ch==='[')depth++;
  if(ch==='}'||ch===']')depth--;
  if(ch==='}'&&depth===2&&arrayKey&&recordStart>=0){let record;try{record=JSON.parse(text.slice(recordStart,i+1));}catch{return result;}const part=renderRecord(arrayKey,record);if(part)result+=part+'\n\n';recordStart=-1;}
  if(ch===']'&&depth===1)arrayKey=null;
  if((ch===','&&depth===1)||(ch==='}'&&depth===0)){
   let entry;try{entry=JSON.parse('{'+text.slice(start,i)+'}');}catch{return result;}
   const keys=Object.keys(entry);if(keys.length!==1||seen.has(keys[0]))return result;
   const key=keys[0];seen.add(key);const part=render(key,entry[key]);
   if(part)result+=part+'\n\n';start=i+1;
   if(depth===0)break;
  }
 }
 return result;
}
module.exports={preview};

'use strict';
const control=require('./project-control.cjs');
const orchestrator=require('./inference-orchestrator.cjs');

// Keep every question and its answer, even when an owner resolves many
// questions with the same scope decision.
function decisions(rows){
 const groups=new Map();
 for(const {question,answer} of rows){
  if(!groups.has(answer))groups.set(answer,[]);
  groups.get(answer).push(question);
 }
 return Array.from(groups,([answer,questions])=>({question:questions.join('\n'),answer}));
}

function sectionBody(name,value){
 const invalid=()=>{throw Object.assign(Error('Write substantive content for '+name+' without placeholder text.'),{code:'MISSING_ARTIFACT_SECTION'});};
 if(typeof value!=='string')invalid();
 const norm=text=>text.trim().toLowerCase().replace(/\s+/g,' ');
 const lines=value.trim().split(/\r?\n/);
 if(/^##\s+/.test(lines[0])&&norm(lines[0].slice(2))===norm(name))lines.shift();
 const body=lines.join('\n').trim();
 if(/^(?:markdown|section|example|placeholder|sample|insert|your)?\s*(?:markdown )?(?:content|text|string|description)(?: here)?[.!]*$/i.test(body))invalid();
 if(!body||[norm(name),norm(name)+' section content',norm(name)+' content','section content','placeholder','tbd'].includes(norm(body)))invalid();
 if(/^##\s+/m.test(body))invalid();
 return body;
}

// Split only on contract boundaries. Partial JSON never becomes an artifact.
// Historical drafts remain in storage. Exclude stale assumption references from
// the writer's reference material so it cannot mistake them for active sources.
function referenceCopy(value,active){
 if(typeof value==='string')return value.split('\n').filter(line=>
  ![...line.matchAll(/\bAS-\d+\b/g)].some(([id])=>!active.has(id))).join('\n');
 if(Array.isArray(value))return value.map(row=>referenceCopy(row,active));
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,referenceCopy(v,active)]));
 return value;
}
async function draft({headings,content,settings,instruction,send,activity,validateCitations}){
 const source=JSON.parse(content);
 const active=new Set((source.assumptions??[]).map(row=>row.id).filter(id=>/^AS-\d+$/.test(id)));
 if(validateCitations){
  for(const key of ['current','previousDraft','upstream','local','rejectedDraft']){
   if(source[key])source[key]=referenceCopy(source[key],active);
  }
 }
 const register=source.key==='functional/context'&&headings.includes('Assumptions')&&active.size&&
  source.assumptions.every(row=>active.has(row.id)&&typeof row.statement==='string'&&row.statement.trim()&&!/^##\s/m.test(row.statement))?
  source.assumptions.map(row=>'- '+row.statement.trim()+' [Assumption '+row.id+']').join('\n'):null;
 const properties=settings.schema.properties;
 const combined={proposedAssumptions:[]},markdown=[];
 const compact=' Write only decision-relevant facts. Aim for 40 words per heading. Do not repeat the outline or duplicate the same decision as an assumption. Use [] when there are no new assumptions. Do not propose facts already supplied by the owner. Human revisions in ownerClarifications take precedence over earlier drafts and outline proposals. Explain unknown costs or figures without placeholders. Do not add ## headings inside values.';
 async function part(names,full=false,retry=false){
  control.check();
  const sections={type:'object',properties:Object.fromEntries(names.map(name=>[name,properties.markdown])),
   required:names,additionalProperties:false};
  const selected={sections,proposedAssumptions:properties.proposedAssumptions};
  if(properties.features&&names.includes('Feature register'))selected.features=properties.features;
  if(properties.criteria&&names.includes('Acceptance criteria'))selected.criteria=properties.criteria;
  const schema={type:'object',properties:selected,required:Object.keys(selected),additionalProperties:false};
  const payload={...source,contract:{...source.contract,headings:names}};
  if(!selected.criteria)delete payload.contract.criteria;
  if(combined.features)payload.draftedFeatures=combined.features;
  if(typeof payload.current==='string'){
   // Do not prime the writer with boilerplate from a failed historical draft.
   payload.current=payload.current.split('\n').filter(line=>!/^(?:markdown content here|string)$/i.test(line.trim())&&!names.some(n=>line.trim().toLowerCase()===n.toLowerCase()+' section content')).join('\n');
  }
  if(payload.selectedFeature)payload.focus='Write only about '+payload.selectedFeature.name+': '+payload.selectedFeature.summary;
  const prompt=instruction+compact+(register?' The Workspace renders the active assumptions register separately. Do not restate it or assign any AS identifiers.':'')+(full?'':' Write only the listed contract headings. Omit structured fields outside this response schema.')+
   (retry?' Use one short sentence per heading. Keep all required lists and source references. Cite only IDs listed in assumptions. Never copy a retired ID from historical text. If support is missing, flag the decision as unresolved.':'');
  let result;
  try{
   const codes=retry?[]:['MODEL_OUTPUT_LIMIT','INVALID_MODEL_JSON'];
   if(names.length>1)codes.push('PROMPT_CONTEXT_LIMIT');
   result=await require('./model-retry.cjs').withRecovery(codes,()=>send(prompt,[{role:'user',content:JSON.stringify(payload)}],true,{...settings,schema}));
  }catch(error){
   if(!['MODEL_OUTPUT_LIMIT','INVALID_MODEL_JSON','PROMPT_CONTEXT_LIMIT'].includes(error.code))throw error;
   if(names.length===1){
    if(retry||error.code==='PROMPT_CONTEXT_LIMIT')throw error;
    return part(names,false,true);
   }
   const mid=Math.ceil(names.length/2);
   await activity('ollama','Drafting artifact in smaller sections',{reason:error.code,sections:names.length});
   await part(names.slice(0,mid));
   await part(names.slice(mid));
   return;
  }
  try{
   if(result?.proposedAssumptions?.some?.(a=>/^(?:string|placeholder|text here)$/i.test(a?.statement?.trim())))
    throw Object.assign(Error('Supply a real assumption or leave the list empty.'),{code:'MISSING_ARTIFACT_SECTION'});
   if(result?.sections){
   const body=names.map(name=>{
    const value=sectionBody(name,result.sections[name]);
    return '## '+name+'\n\n'+value.trim();
   }).join('\n\n');
   result={...result,markdown:body};
   delete result.sections;
  }
  }catch(error){
   if(error.code!=='MISSING_ARTIFACT_SECTION'||retry)throw error;
   await activity('ollama','Repairing incomplete artifact sections',{sections:names.length});
   return part(names,full,true);
  }
  // Repair only this batch. Never silently remove or remap an unsupported citation.
  if(validateCitations&&typeof result?.markdown==='string'){
   try{validateCitations(result.markdown);}
   catch(error){
    if(retry||error.code!=='INVALID_ARTIFACT_SOURCE')throw error;
    await activity('ollama','Repairing unsupported assumption citations',{sections:names.length});
    return part(names,full,true);
   }
  }
  if(full)return result;
  if(typeof result?.markdown!=='string'||!Array.isArray(result.proposedAssumptions))throw Error('Invalid artifact section response.');
  const offset=combined.proposedAssumptions.length;
  const body=result.markdown.replace(/\[Assumption Draft (\d+)\]/g,(_,index)=>{
   if(+index<1||+index>result.proposedAssumptions.length)throw Error('Invalid assumption citation in artifact section.');
   return '[Assumption Draft '+(+index+offset)+']';
  });
  markdown.push(body.trim());
  combined.proposedAssumptions.push(...result.proposedAssumptions);
  for(const field of ['features','criteria'])if(selected[field])combined[field]=result[field];
 }
 const complete=await part(register?headings.filter(h=>h!=='Assumptions'):headings,true);
 const output=complete??{...combined,markdown:markdown.join('\n\n')};
 if(register){
  validateCitations?.(register);
  return {...output,markdown:'## Assumptions\n\n'+register+'\n\n'+output.markdown};
 }
 return output;
}
const reviewSuffix=' Review only the supplied excerpt. Other sections are reviewed separately. Do not flag omissions outside reviewSections.';
function reviewSlices(content){
 let input;
 try{input=JSON.parse(content);}catch{}
 const parts=typeof input?.draft==='string'?input.draft.split(/(?=^## [^#])/m):[];
 if(parts.length<2||parts.length>orchestrator.policy.maxSections)return null;
 const headings=parts.map(part=>part.match(/^## (.+)/m)?.[1]||'Introduction');
 return {parts,excerpt:(rows,offset)=>JSON.stringify({...input,draft:rows.join(''),reviewSections:headings.slice(offset,offset+rows.length)})};
}
async function review(instruction,messages,settings,send,activity,bounded=true){
 const last=messages.at(-1);
 const slices=reviewSlices(require('./document-retry.cjs').reviewInput()??last.content);
 if(!slices)return reviewPart(instruction,messages,settings,send,activity,bounded);
 const {parts,excerpt}=slices;
 async function check(rows,offset){
  const whole=rows.length===parts.length;
  const subset=whole?messages:[...messages.slice(0,-1),{...last,content:excerpt(rows,offset)}];
  const prompt=whole?instruction:instruction+reviewSuffix;
  const invoke=()=>reviewPart(prompt,subset,settings,send,activity,bounded||!whole);
  if(rows.length===1)return invoke();
  const splitCodes=orchestrator.overflow;
  try{
   if(settings.planReview?.(subset,prompt)===false)throw Object.assign(Error('Review requires smaller sections'),{code:'PROMPT_CONTEXT_LIMIT'});
   return await require('./model-retry.cjs').withRecovery(splitCodes,invoke);
  }
  catch(error){
   if(!splitCodes.includes(error.code))throw error;
   await activity('ollama','Reviewing artifact in smaller sections',{reason:error.code,sections:rows.length});
   const [first,second]=orchestrator.partition(rows);
   const left=await check(first,offset);
   const right=await check(second,offset+first.length);
   if(!Array.isArray(left?.issues)||!Array.isArray(right?.issues))throw Error('Invalid artifact critic response.');
   return {issues:[...left.issues,...right.issues]};
  }
 }
 return check(parts,0);
}
async function reviewPart(instruction,messages,settings,send,activity,bounded){
 if(!bounded)return send(instruction,messages,true,settings);
 const issues=settings.schema.properties.issues;
 const request=(limit,extra)=>send(instruction+' Report up to '+limit+' distinct material findings, one sentence each. '+extra,messages,true,
  {...settings,schema:{...settings.schema,properties:{issues:{...issues,maxItems:limit}}}});
 try{return await require('./model-retry.cjs').withRecovery(['MODEL_OUTPUT_LIMIT','INVALID_MODEL_JSON'],()=>request(8,''));}
 catch(error){
  if(!['MODEL_OUTPUT_LIMIT','INVALID_MODEL_JSON'].includes(error.code))throw error;
  await activity('ollama','Retrying incomplete artifact review',{reason:error.code});
  return request(3,'Prioritize unsupported claims, missing requirements and conflicts. Keep each finding under 30 words.');
 }
}
module.exports={reviewSlices,reviewSuffix,draft,decisions,sectionBody,review};

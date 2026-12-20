'use strict';
const string={type:'string',minLength:1,maxLength:6000},strings={type:'array',maxItems:80,items:string};
const object=properties=>({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
const list=items=>({type:'array',maxItems:80,items});
const choice=values=>({type:'string',enum:values});
const reference=object({id:string,path:string,sha256:string});
const requirement=object({id:string,text:string,mandatory:{type:'boolean'},componentId:string,
 discovery:choice(['present_verified','present_unverified','partial','missing','unknown','not_applicable']),evidenceIds:strings,remediation:string});
const component=object({id:string,name:string,responsibility:string,technology:string,version:string,dependsOn:strings});
const decision=object({id:string,title:string,choice:string,rationale:string,alternatives:strings,componentIds:strings});
const criterion=object({id:string,type:choice(['command','file','http','service','trace','work_package']),required:{type:'boolean'},
 requirementId:string,command_ref:{type:'string'},file_ref:{type:'string'},target_ref:{type:'string'},
 timeout_seconds:{type:'number',minimum:1,maximum:600},expect:{type:'object',additionalProperties:true}});
const dictionary=items=>({type:'object',additionalProperties:items});
const manifest=object({schemaVersion:{type:'number',const:1},manifestVersion:{type:'number',minimum:1},projectId:string,
 mode:choice(['greenfield','brownfield']),objectives:strings,constraints:strings,observedArchitecture:strings,targetArchitecture:string,
 components:list(component),dataFlows:list(object({id:string,from:string,to:string,description:string})),
 runtimes:strings,databases:strings,repositoryStructure:strings,infrastructure:strings,environments:strings,
 authentication:strings,authorization:strings,secretReferences:strings,observability:strings,
 commands:dictionary(list(string)),files:dictionary(string),targets:dictionary(string),decisions:list(decision),
 foundationRequirements:list(requirement),acceptanceCriteria:list(criterion),evidence:list(reference),uncertainties:strings});
const requirements=object({summary:string,requirements:list(object({id:string,text:string,acceptance:strings})),constraints:strings,uncertainties:strings});
// Optional additions preserve historical manifests and requirements artifacts.
manifest.properties.patternBinding=require('./patterns.cjs').schemas.binding;
const clarificationText={type:'string',minLength:1,maxLength:Infinity};
const clarification=object({id:string,response:clarificationText});
Object.assign(clarification.properties,{question:clarificationText,followUp:clarificationText});
requirements.properties.clarifications={type:'array',maxItems:Infinity,items:clarification};
requirements.properties.architectureConstraints=list(require('./patterns.cjs').schemas.constraint);
const feature=object({id:string,title:string,outcome:string,componentIds:strings,decisionIds:strings,requirementIds:strings,dependsOn:strings});
const plan=object({foundation:list(feature),features:list(feature),milestones:strings});
const question=object({question:string,reason:string,requirement:string,kind:choice(['decision','fact']),
 alternatives:list(object({id:string,label:string,tradeoff:string})),recommended:{type:'string'}});
function validate(schema,value,at='$'){
 if(schema.const!==undefined&&value!==schema.const)throw Error(at+' must equal '+schema.const);
 if(schema.enum&&!schema.enum.includes(value))throw Error(at+' has unsupported value');
 if(schema.type==='object'){
  if(!value||Array.isArray(value)||typeof value!=='object')throw Error(at+' must be object');
  for(const key of schema.required||[])if(!Object.hasOwn(value,key))throw Error(at+'.'+key+' required');
  for(const [key,item] of Object.entries(value)){
   const child=schema.properties?.[key]??schema.additionalProperties;
   if(!child)throw Error(at+'.'+key+' not allowed');if(child!==true)validate(child,item,at+'.'+key);
  }
 }else if(schema.type==='array'){
  if(!Array.isArray(value)||value.length>(schema.maxItems??100)||value.length<(schema.minItems??0))throw Error(at+' array bounds');
  value.forEach((item,index)=>validate(schema.items,item,at+'['+index+']'));
 }else if(schema.type!==undefined&&typeof value!==schema.type)throw Error(at+' must be '+schema.type);
 if(schema.type==='number'&&(!Number.isFinite(value)||value<(schema.minimum??-Infinity)||value>(schema.maximum??Infinity)))throw Error(at+' invalid number');
 if(schema.type==='string'&&schema.pattern&&!new RegExp(schema.pattern).test(value))throw Error(at+' must match '+schema.pattern+'; use distinct sequential IDs, not field names');
 if(schema.type==='string'&&(value.length<(schema.minLength??0)||value.length>(schema.maxLength??10000)))throw Error(at+' string bounds');
 return value;
}
function unique(items){const ids=new Set();for(const item of items){if(!/^[A-Za-z][A-Za-z0-9_.-]{0,119}$/.test(item.id)||ids.has(item.id))throw Error('Invalid or duplicate identifier '+item.id);ids.add(item.id);}return ids;}
function validateTopology(value){
 const ids=unique(value.components);unique(value.dataFlows);unique(value.decisions);
 const reference=(id,path)=>{if(!ids.has(id))throw Error('Invalid topology reference '+id+' at '+path+'; use component IDs, not display names. Declared component IDs: '+[...ids].join(', ')+'. Actions and payloads belong in dataFlows.description, not endpoints.');};
 for(const c of value.components){c.dependsOn.forEach((id,index)=>reference(id,'components.'+c.id+'.dependsOn['+index+']'));if(c.dependsOn.includes(c.id))throw Error('Invalid self dependency');}
 for(const f of value.dataFlows){reference(f.from,'dataFlows.'+f.id+'.from');reference(f.to,'dataFlows.'+f.id+'.to');}for(const d of value.decisions)d.componentIds.forEach((id,index)=>reference(id,'decisions.'+d.id+'.componentIds['+index+']'));
 const visiting=new Set(),done=new Set();function visit(id){if(visiting.has(id))throw Error('Invalid cyclic component dependency: '+[...visiting,id].join(' -> ')+'. dependsOn means static code dependency, not request/response flow; keep return messages in dataFlows and remove the reverse code dependency.');if(done.has(id))return;visiting.add(id);value.components.find(c=>c.id===id).dependsOn.forEach(visit);visiting.delete(id);done.add(id);}ids.forEach(visit);
 return value;
}
function validateEngineering(value){
 for(const [key,argv] of Object.entries(value.commands))if(!/^[a-z][a-z0-9_.-]*$/.test(key)||!argv.length||argv.some(x=>!x||/[\r\n\0]/.test(x)))throw Error('Invalid argv reference');
 for(const argv of Object.values(value.commands))if(/\s/.test(argv[0])&&!/^(?:[a-z]:[\\/]|\/|\.\/)/i.test(argv[0]))throw Error('Invalid argv executable: separate executable and arguments, for example ["ls","README.md"]');
 for(const file of Object.values(value.files))if(/^(?:[a-z]:|\/)|(?:^|\/)\.\.(?:\/|$)|\\|(?:^|\/)\.env/i.test(file))throw Error('Unsafe file reference');
 for(const target of Object.values(value.targets)){const u=new URL(target);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash)throw Error('Unsafe endpoint reference in targets: HTTP health URLs only; put repository paths in files and use targets:{} when no network service applies');}
 if(value.secretReferences.some(ref=>!/^\$\{[A-Z_][A-Z0-9_]*\}$|^env:[A-Z_][A-Z0-9_]*$/.test(ref)))throw Error('Invalid secret reference; use env:NAME');
 return value;
}
function validateManifest(value,projectId){
 validate(manifest,value);if(value.projectId!==projectId||!Number.isInteger(value.manifestVersion))throw Error('Manifest identity/version mismatch');
 validateEngineering(value);
 const components=unique(value.components),decisions=unique(value.decisions),requirements=unique(value.foundationRequirements);unique(value.acceptanceCriteria);unique(value.dataFlows);unique(value.evidence);
 const refs=(values,allowed)=>{for(const id of values)if(!allowed.has(id))throw Error('Unknown manifest reference '+id);};
 for(const c of value.components){refs(c.dependsOn,components);if(c.dependsOn.includes(c.id))throw Error('Self dependency');}
 const visited=new Set(),visiting=new Set();function visit(id){if(visiting.has(id))throw Error('Cyclic component dependency');if(visited.has(id))return;visiting.add(id);for(const dep of value.components.find(c=>c.id===id).dependsOn)visit(dep);visiting.delete(id);visited.add(id);}for(const id of components)visit(id);
 for(const d of value.decisions)refs(d.componentIds,components);
 for(const flow of value.dataFlows)refs([flow.from,flow.to],components);
 const evidence=new Set(value.evidence.map(e=>e.id));
 for(const r of value.foundationRequirements){refs([r.componentId],components);refs(r.evidenceIds,evidence);if(r.discovery==='present_verified'&&!r.evidenceIds.length)throw Error('Verified Foundation requires evidence');}
 for(const c of value.acceptanceCriteria){refs([c.requirementId],requirements);if(!Number.isInteger(c.timeout_seconds))throw Error('Integer timeout required');
  const expectedKeys=c.type==='command'?['exit_code']:c.type==='file'?['exists','sha256']:['http','service'].includes(c.type)?['status']:[];
  if(Object.keys(c.expect).some(key=>!expectedKeys.includes(key)))throw Error('Invalid expectation for '+c.id+': supported '+c.type+' fields are '+expectedKeys.join(', '));
  if(c.expect.exists!==undefined&&typeof c.expect.exists!=='boolean')throw Error('Invalid file exists expectation');
  if(c.expect.sha256!==undefined&&!/^[a-f0-9]{64}$/.test(c.expect.sha256))throw Error('Invalid checksum expectation');
  if(c.expect.exit_code!==undefined&&!Number.isInteger(c.expect.exit_code))throw Error('Invalid exit code expectation');
  if(c.expect.status!==undefined&&(!Number.isInteger(c.expect.status)||c.expect.status<100||c.expect.status>599))throw Error('Invalid HTTP status expectation');
  const used=c.type==='command'?['command_ref']:c.type==='file'?['file_ref']:c.type==='service'?['command_ref','target_ref']:['target_ref'];
  if(['command_ref','file_ref','target_ref'].some(key=>!used.includes(key)&&c[key]))throw Error('Invalid unused acceptance reference');
  const reference=c.type==='command'?['commands',c.command_ref]:c.type==='file'?['files',c.file_ref]:['targets',c.target_ref];
  if(!reference[1]||!Object.hasOwn(value[reference[0]],reference[1]))throw Error('Unresolved acceptance target for '+c.id+': use '+reference[0]+' reference keys '+Object.keys(value[reference[0]]).join(', '));
  if(c.type==='file'&&c.expect.sha256){const observed=value.evidence.find(e=>e.sha256===c.expect.sha256);if(observed&&observed.path!==value.files[c.file_ref])throw Error('Invalid checksum target: files values must be repository paths, not hashes; expected '+observed.path);}
  if(c.type==='service'&&(!c.command_ref||!Object.hasOwn(value.commands,c.command_ref)))throw Error('Service startup command reference required');
 }
 for(const r of value.foundationRequirements.filter(r=>r.mandatory&&r.discovery!=='not_applicable'))if(!value.acceptanceCriteria.some(c=>c.requirementId===r.id&&c.required))throw Error('Mandatory Foundation requirement lacks executable acceptance: '+r.id);
 for(const [key,argv] of Object.entries(value.commands))if(!/^[a-z][a-z0-9_.-]*$/.test(key)||!argv.length||argv.some(x=>!x||/[\r\n\0]/.test(x)))throw Error('Invalid argv reference');
 for(const path of Object.values(value.files))if(/^(?:[a-z]:|\/)|(?:^|\/)\.\.(?:\/|$)|\\|(?:^|\/)\.env/i.test(path))throw Error('Unsafe file reference');
 // Values are references only. Never accept credentials embedded in endpoints.
 for(const target of Object.values(value.targets)){const url=new URL(target);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('Unsafe endpoint reference');}
 if(value.secretReferences.some(ref=>!/^\$\{[A-Z_][A-Z0-9_]*\}$|^env:[A-Z_][A-Z0-9_]*$/.test(ref)))throw Error('Use environment names for secret references');
 require('./patterns.cjs').validateBinding(value);
 return value;
}
function validatePlan(value,m,approvedRequirements={requirements:[]}){validate(plan,value);unique([...value.foundation,...value.features]);
 const items=[...value.foundation,...value.features],byId=new Map(items.map(i=>[i.id,i])),foundationItems=new Set(value.foundation.map(i=>i.id));
 for(const item of items)for(const id of item.dependsOn){if(!byId.has(id))throw Error('Unknown plan dependency '+id);if(foundationItems.has(item.id)&&!foundationItems.has(id))throw Error('Foundation work cannot depend on feature work');}
 const visiting=new Set(),done=new Set();function visit(id){if(visiting.has(id))throw Error('Cyclic plan dependency');if(done.has(id))return;visiting.add(id);byId.get(id).dependsOn.forEach(visit);visiting.delete(id);done.add(id);}byId.forEach((_,id)=>visit(id));
 const components=new Set(m.components.map(c=>c.id)),decisions=new Set(m.decisions.map(d=>d.id)),requirements=new Set([...m.foundationRequirements,...approvedRequirements.requirements].map(r=>r.id));
 for(const item of [...value.foundation,...value.features]){for(const [key,set] of [['componentIds',components],['decisionIds',decisions],['requirementIds',requirements]])for(const id of item[key])if(!set.has(id))throw Error('Unknown plan architecture reference '+id);if(!item.componentIds.length)throw Error('Plan item must identify components');}
 const unnecessary=new Set(m.foundationRequirements.filter(r=>['present_verified','not_applicable'].includes(r.discovery)).map(r=>r.id));
 const foundationIds=new Set(m.foundationRequirements.map(r=>r.id));
 if(value.foundation.some(i=>i.requirementIds.some(id=>!foundationIds.has(id))))throw Error('Foundation work must reference Foundation requirements');
 if(value.foundation.some(i=>!i.requirementIds.length||i.requirementIds.every(id=>unnecessary.has(id))))throw Error('Redundant Foundation work');
 const missing=m.foundationRequirements.filter(r=>r.mandatory&&['missing','partial','unknown'].includes(r.discovery)&&!value.foundation.some(i=>i.requirementIds.includes(r.id)));
 if(missing.length)throw Error('Mandatory Foundation implementation is missing from plan: '+missing.map(r=>r.id).join(', '));
 require('./patterns.cjs').validatePlan(value,m);
 return value;
}
function validateQuestion(value){
 validate(question,value);
 if(value.kind==='fact'&&(value.alternatives.length||value.recommended))throw Error('Invalid factual question: alternatives must be empty and recommended must be empty');
 if(value.kind==='decision'&&(value.alternatives.length<2||value.alternatives.length>4||!value.alternatives.some(a=>a.id===value.recommended)))throw Error('Invalid decision question: 2-4 alternatives and their recommended ID required');
 if(value.alternatives.length)unique(value.alternatives);
 return value;
}
function exportedSchemas(){
 const expected={command:{exit_code:{type:'integer'}},file:{exists:{type:'boolean'},sha256:{type:'string',pattern:'^[a-f0-9]{64}$'}},http:{status:{type:'integer',minimum:100,maximum:599}},service:{status:{type:'integer',minimum:100,maximum:599}},trace:{},work_package:{}};
 const checks=Object.entries(expected).map(([type,properties])=>{
  const value=structuredClone(criterion);value.properties.type={const:type};value.properties.timeout_seconds={type:'integer',minimum:1,maximum:600};value.properties.expect={type:'object',additionalProperties:false,properties};
  const refs=type==='command'?['command_ref']:type==='file'?['file_ref']:type==='service'?['command_ref','target_ref']:['target_ref'];
  for(const field of ['command_ref','file_ref','target_ref'])value.properties[field]=refs.includes(field)?{type:'string',minLength:1}:{const:''};
  return value;
 });
 const criteria={type:'array',maxItems:80,items:{oneOf:checks}},stack=structuredClone(manifest);
 stack.properties.acceptanceCriteria=criteria;
 return {manifest:{$schema:'https://json-schema.org/draft/2020-12/schema',...stack},criteria:{$schema:'https://json-schema.org/draft/2020-12/schema',...criteria}};
}
module.exports={schemas:{manifest,requirements,plan,question,criteria:list(criterion)},exportedSchemas,validate,validateManifest,validatePlan,validateQuestion,validateTopology,validateEngineering,unique};

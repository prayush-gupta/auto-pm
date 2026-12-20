'use strict';
const purposes={'technical/hld':'architecture','technical/data-model':'database','technical/api-catalog':'api','pm/work-breakdown.json':'stories'};
function purpose(key){
 return Object.hasOwn(purposes,key)?purposes[key]:key.startsWith('technical/lld/')?'implementation':key.startsWith('technical/')?'architecture':key;
}
function prepare(designs,task){
 if(!['architecture','database','api','implementation','stories','functional QA'].includes(task))return designs;
 const clients=new Set(),flows=new Set(),screens=[],paths=[],coverage=[],seen=new Set();
 function unique(list,item){
  const key=JSON.stringify(item);
  if(!seen.has(key)){seen.add(key);list.push(item);}
 }
 for(const {kind,spec={}} of designs){
  if(kind==='UI'&&spec.device)clients.add(spec.device);
  if(Array.isArray(spec.paths)){
   const {paths:steps,title,requirements,accent,wireframe,css,palette,assets,typography,renderInstructions,...rules}=spec;
   if(Object.keys(rules).length)unique(paths,{kind,title,...rules});
   for(const path of spec.paths){
    const nodes=[path.start,...(path.transitions??[]).map(step=>step.to)].filter(Boolean);
    if(kind==='Data flows'&&nodes.length>1&&!path.name)flows.add(nodes.join(' → '));
    if(kind!=='Data flows'||path.name||spec.requirements||Object.keys(path).some(k=>!['start','transitions'].includes(k))||path.transitions?.some(step=>Object.keys(step).some(k=>k!=='to')))
     {
      let group=coverage.findIndex(x=>JSON.stringify(x)===JSON.stringify(spec.requirements));
      if(group<0&&spec.requirements)group=coverage.push(spec.requirements)-1;
      unique(paths,{kind,...path,...(group>=0?{coverageIndex:group}:{})});
     }
   }
   continue;
  }
  const {accent,wireframe,css,typography,palette,assets,renderInstructions,inventory={},sections=[],...rest}=spec;
  const screen={...rest,...inventory};
  for(const [key,value] of Object.entries(rest))if(key in inventory&&JSON.stringify(value)!==JSON.stringify(inventory[key]))screen['design_'+key]=value;
  const fields=sections.flatMap(section=>(section.controls??[]).map(({role,label,value,...rules})=>
   [role,label,...(value!==undefined?[value]:[]),...(Object.keys(rules).length?[rules]:[])]));
  if(fields.length){
   if(JSON.stringify(fields.map(x=>x[1]))===JSON.stringify(screen.controls))delete screen.controls;
   screen.fields=fields;
  }
  const details=sections.filter(item=>item&&typeof item==='object').map(({controls,heading,...other})=>({...other,...(heading&&heading!==screen.purpose?{heading}:{})})).filter(item=>Object.keys(item).length);
  if(details.length)screen.sectionDetails=details;
  if(screen.outcomes?.length===1&&screen.outcomes[0]===screen.purpose)delete screen.outcomes;
  if(screen.entry===screen.title)delete screen.entry;
  if(screen.subtitle===screen.purpose)delete screen.subtitle;
  if(screen.primaryAction===screen.exit)delete screen.primaryAction;
  for(const key of Object.keys(screen))if(screen[key]===''||Array.isArray(screen[key])&&!screen[key].length)delete screen[key];
  if(Object.keys(screen).some(k=>k!=='device'))unique(screens,screen);
 }
 const result={clients:[...clients],dataFlows:[...flows],...(screens.length?{screens,fieldOrder:'role, label, optional value and rules'}:{}),...(paths.length?{paths,coverage}:{})};
 // Repeated columns have one explicit default. Each row can still override it.
 if(screens.length>2){
  const defaults={};
  for(const key of ['device','roles','entry','states']){
   if(screens[0][key]!==undefined&&screens.every(row=>JSON.stringify(row[key])===JSON.stringify(screens[0][key]))){
    defaults[key]=screens[0][key];
    for(const row of screens)delete row[key];
   }
  }
  if(Object.keys(defaults).length)result.screenDefaults=defaults;
  if(task==='architecture'||task==='implementation'){
   result.screenColumns=[...new Set(screens.flatMap(Object.keys))];
   result.screens=screens.map(screen=>result.screenColumns.map(k=>screen[k]??null));
  }
 }
 if(paths.length&&(task==='architecture'||task==='implementation')){
  result.transitionColumns=['to','action','additional rules'];
  for(const path of paths)if(Array.isArray(path.transitions))path.transitions=path.transitions.map(({to,action,...rules})=>Object.keys(rules).length?[to,action,rules]:[to,action]);
 }
 if(task==='database'||task==='api')result.paths?.sort((a,b)=>Number(b.kind==='Data flows')-Number(a.kind==='Data flows'));
 if(task==='stories')result.paths?.sort((a,b)=>Number(b.kind==='Workflows')-Number(a.kind==='Workflows'));
 return result;
}
// The scope object belongs to one loaded feature. Never share derived content
// between project loads, even if the source bytes happen to be identical.
const derived=new WeakMap();
function approved(scope,revision,designs,task){
 const key=require('node:crypto').createHash('sha256').update(JSON.stringify(['ux/package',revision,task,'projection-v2',designs])).digest('hex');
 if(!derived.has(scope))derived.set(scope,new Map());
 const entries=derived.get(scope);
 if(!entries.has(key)){
  if(entries.size>=12)entries.delete(entries.keys().next().value);
  entries.set(key,prepare(designs,task));
 }
 return structuredClone(entries.get(key));
}
function planning(scope,source){
 if(scope.content?.settings?.summarizeContext===false||!Array.isArray(source?.approvedDesigns))return source;
 const {approvedDesigns,revision,...reference}=source;
 return {...reference,revision,architecture:approved(scope,revision,approvedDesigns,'architecture')};
}
// Bring older retries forward from their own approved snapshot. Keep the
// stored input intact for diagnostics and the original token overhead.
function retryInput(call,key,settings){
 const raw=call?.input,task=purpose(key);
 if(call.prepared||settings?.summarizeContext===false||task===key||typeof raw!=='string'||!raw.includes('"approvedDesigns"'))return raw;
 let input;
 try{input=JSON.parse(raw);}catch{return raw;}
 if(input?.key!==key||!Array.isArray(input.upstream))return raw;
 const row=input.upstream.find(item=>item?.key==='ux/package'&&Array.isArray(item.approvedDesigns));
 if(!row)return raw;
 row.architecture=prepare(row.approvedDesigns,task);
 delete row.approvedDesigns;
 delete row.designInstructions;
 return JSON.stringify(input);
}
// A baseline often repeats the complete ADR on every component. Only replace
// exact matches, keeping earlier revisions and locally different decisions.
function foundationReferences(scope,manifest){
 const baseline=scope?.baseline;
 if(!Array.isArray(baseline?.components)||baseline.decisions||scope.locked||scope.protected||baseline.locked||baseline.protected)return scope;
 if(!baseline.components.every(c=>c&&(!c.decisions||Array.isArray(c.decisions)&&c.decisions.every(d=>d?.id&&!d.locked&&!d.protected))&&(!c.requirements||Array.isArray(c.requirements))))return scope;
 if(manifest&&(!Array.isArray(manifest.components)||!Array.isArray(manifest.decisions)))return scope;
 const same=require('node:util').isDeepStrictEqual;
 const decisions=[];
 const components=baseline.components.map(row=>{
  if(row.locked||row.protected||!Array.isArray(row.decisions))return row;
  const {decisions:records,...out}=row;
  out.decisionRefs=records.map(record=>{
   if(record.id&&manifest?.decisions?.some(d=>same(d,record)))return {manifestDecision:record.id};
   let index=decisions.findIndex(d=>same(d,record));
   if(index<0)index=decisions.push(record)-1;
   return {baselineDecisionIndex:index};
  });
  const requirements=row.requirements||[];
  const component=manifest?.components?.find(c=>c.id===row.key);
  if(component){
   const stack=[component.technology,component.version].filter(Boolean).join(' ');
   const description=[component.name+' · '+stack+' · '+component.responsibility,...requirements,...records.map(d=>d.title+' — '+d.choice)].join('\n');
   if(description===row.description){delete out.description;out.manifestComponent=row.key;}
  }
  if(row.decision&&row.decision===[...records.map(d=>d.rationale),...requirements].join('\n'))delete out.decision;
  return out;
 });
 return {...scope,baseline:{...baseline,components,decisions}};
}

// Task inventory needs screen and workflow coverage. Control rendering data
// stays on the pinned UX revision for design and implementation.
function inventoryUx(ux){
 const a=ux?.architecture;
 if(!Array.isArray(a?.screenColumns)||!Array.isArray(a.screens)||ux.locked||ux.protected||a.locked||a.protected)return ux;
 const columns=['title','device','requirements','purpose','roles','validation'].filter(k=>a.screenColumns.includes(k));
 if(!columns.includes('title')||!a.screens.every(Array.isArray)||a.paths&&!Array.isArray(a.paths))return ux;
 if(a.paths?.some(p=>!p||p.protected||p.locked))return ux;
 const screens=a.screens.map(row=>columns.map(k=>row[a.screenColumns.indexOf(k)]));
 const paths=a.paths?.map(({transitions,...path})=>Array.isArray(transitions)&&transitions.every(t=>Array.isArray(t)&&t.length<=2)
  ?{...path,destinations:transitions.map(t=>t[0])}:{...path,transitions});
 return {...ux,architecture:{...a,screenColumns:columns,screens,paths}};
}
module.exports={purpose,prepare,approved,planning,retryInput,foundationReferences,inventoryUx};

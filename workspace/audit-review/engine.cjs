'use strict';
const {hash}=require('../planning-modes.cjs');
const {randomUUID}=require('node:crypto');
const {analyze}=require('../intelligence/traceability.cjs');
const passes=['acquire','extract','match','identify','verify','consolidate','publish'];
const unique=a=>[...new Set(a)].sort();
const version='claims-3';
const {normalize}=require('../recon-values.cjs');
const graphIndexes=new WeakMap();
function targeted(r,filter){return !filter||[r.id,r.component,r.epic,r.id.replace(/^doc\//,'')].includes(filter);}
function start(scope,mode,limits,previous={},now=Date.now()){
 if(!['reconciliation','improvement'].includes(mode)||!scope.features.length||!scope.project)throw Error('Invalid audit scope');
 if(!Number.isInteger(limits.seconds)||limits.seconds<1||limits.seconds>1800||
    !Number.isInteger(limits.calls)||limits.calls<0||limits.calls>500||!limits.model)throw Error('Choose finite limits and an analysis method');
 return {id:randomUUID(),scope,mode,limits,pass:0,cursor:0,status:'running',deadline:now+1000*limits.seconds,calls:0,
  checkpoints:[],cache:previous.cache||{},claims:[],results:[],findings:[],reused:0};
}
function resume(run,now=Date.now()){
 if(!['partial','cancelled'].includes(run.status))throw Error('Only paused audits can continue');
 run.status='running';run.deadline=now+1000*run.limits.seconds;run.calls=0;delete run.reason;
}
function pause(run,reason,status='partial'){
 run.status=status;run.reason=reason;run.checkpoints.push({pass:passes[run.pass],cursor:run.cursor,reason,calls:run.calls});
}
// Only server-side adapters supply records. Never accept authority, links or proofs from a request or model.
function acquire(run,records){
 const {project,features}=run.scope;
 const rows=records.filter(r=>r.project===project&&features.includes(r.feature)&&r.current===true&&r.revision!=null);
 const keys=new Set(rows.map(r=>r.feature+':'+r.id));
 if(keys.size!==rows.length)throw Error('Ambiguous evidence identity');
 run.rows=rows;
 run.sources=rows.filter(r=>['requirement','spec','decision','document'].includes(r.type)&&r.approved===true)
  .flatMap(r=>Array.from({length:Math.ceil(r.text.length/16000)},(_,i)=>({...r,offset:i*16000,text:r.text.slice(i*16000,(i+1)*16000)})));
 if(run.scope.filter){
  const selected=rows.filter(r=>targeted(r,run.scope.filter));
  const linked=new Set(selected.flatMap(r=>(r.refs||[]).filter(ref=>ref.verified).map(ref=>ref.feature+':'+ref.id)));
  if(selected.some(r=>['requirement','document','decision','spec','story','epic'].includes(r.type))){
   run.sources=run.sources.filter(r=>targeted(r,run.scope.filter)||linked.has(r.feature+':'+r.id));
  }
  if(!selected.length)run.limitations=[...(run.limitations||[]),'Selected target was not found in this snapshot'];
 }
 if(!run.sources.length)run.limitations=[...(run.limitations||[]),'No current approved claims in this selection'];
 const graph=analyze(rows.map(r=>({source_id:r.feature,id:r.id,title:r.title||r.id,version:r.revision,content_type:r.type,
  metadata:{path:r.path,imports:r.imports,references:[]}})));
 for(const r of rows)for(const ref of r.refs||[]){
  const to=ref.feature+':'+ref.id;
  if(keys.has(to))graph.edges.push({from:r.feature+':'+r.id,to,relationship:ref.kind||'reference',confirmed:ref.verified===true});
 }
 run.graph={nodes:graph.nodes,edges:graph.edges};
 for(const row of rows.filter(r=>r.type==='implementation'&&r.key)){
  for(const claim of rows.filter(c=>c.approved&&c.feature===row.feature&&c.text?.includes(row.key))){
   graph.edges.push({from:claim.feature+':'+claim.id,to:row.feature+':'+row.id,relationship:'matching_key',confirmed:false});
  }
 }
}
function trace(graph,id){
 return graph.edges.filter(e=>e.from===id||e.to===id).map(e=>({...e,target:e.from===id?e.to:e.from}));
}
function extract(run,source,facts){
 const lines=facts||source.text.split(/\r?\n/).filter(s=>s.trim()&&(source.type==='requirement'||source.type==='decision'||/\b(must|shall|required)\b|[:=]\s*\d/i.test(s))).map(verbatim=>({verbatim}));
 for(const [i,f] of lines.entries()){
  if(!f.verbatim?.trim()||!source.text.includes(f.verbatim))throw Error('Uncited claim');
  const field=/^\s*([\w.-]+)\s*[:=]\s*["']?([\w.-]+)["']?\s*;?\s*$/.exec(f.verbatim);
  const key=field?.[1]||source.key;
  run.claims.push({id:source.id,feature:source.feature,revision:source.revision,type:source.type,key,
   entity:f.entity,attribute:f.attribute,unit:f.unit,
   identity:[source.feature,source.id,source.offset,key||i],expected:f.verbatim,value:field?.[2],semanticValue:f.value,applicable:source.applicable});
 }
}
function match(run,c){
 const seen=new Set([c.feature+':'+c.id]),pending=[...seen];
 let index=graphIndexes.get(run);
 if(!index){
 const adjacent=new Map();
 for(const e of run.graph.edges.filter(e=>e.confirmed)){
  for(const [a,b] of [[e.from,e.to],[e.to,e.from]]){
   if(!adjacent.has(a))adjacent.set(a,[]);
   adjacent.get(a).push(b);
  }
 }
 const byId=new Map(run.rows.map(r=>[r.feature+':'+r.id,r]));
 const keys=new Map();
 for(const row of run.rows)if(row.key){if(!keys.has(row.key))keys.set(row.key,[]);keys.get(row.key).push(row);}
 graphIndexes.set(run,index={adjacent,byId,keys});
 }
 const {adjacent,byId,keys}=index;
 while(pending.length){
  for(const id of adjacent.get(pending.pop())||[]){
   const row=byId.get(id);
   if(seen.has(id)||['requirement','decision','document','spec'].includes(row.type))continue;
   seen.add(id);
   if(['story','task','pr','commit','implementation'].includes(row.type))pending.push(id);
  }
 }
 for(const r of keys.get(c.key)||[])if(r.feature===c.feature||r.shared===true)seen.add(r.feature+':'+r.id);
 return [...seen].sort().map(id=>byId.get(id));
}
function classify(c,rows,mode){
 const plans=rows.filter(r=>r.type==='story'),code=rows.filter(r=>r.type==='implementation');
 const actual=code.filter(r=>r.key===c.key&&c.key&&r.effective===true&&r.verified===true);
 const qa=rows.filter(r=>r.type==='qa'&&r.passed===true&&r.verified===true&&r.claim===c.id);
 const result=(status,category,reason,action,extra={})=>({status,category,reason,action,...extra});
 if(c.type==='component'&&mode==='reconciliation'){
  return result('missing_traceability','orphaned_implementation','No explicit requirement reference for '+c.id,'Check scope and add a verified requirement link');
 }
 if(c.applicable===false)return result('not_applicable');
 if(mode==='improvement'){
  const copies=code.filter(r=>r.digest&&code.some(b=>b!==r&&b.digest===r.digest&&b.component!==r.component));
  if(copies.length)return result('suggestion','reuse','Identical implementations in '+unique(copies.map(r=>r.component)).join(', '),
   'Review a shared implementation and migrate one consumer first.',{benefit:'Maintain one copy of the rule',risk:'Shared release coupling',alternative:'Keep separate copies with contract tests'});
  if(plans.length>1&&plans.every(p=>Array.isArray(p.criteria)&&!p.criteria.length))return result('suggestion','documentation','Linked stories lack acceptance criteria',
   'Record a shared example for '+c.id,{benefit:'Clarify expected behaviour across stories',risk:'Examples can become stale',alternative:'Link a maintained specification'});
  return result('examined');
 }
 if(plans.length&&plans.every(p=>p.future===true)&&!code.length)return result('not_yet_implemented');
 const gap=(category,reason,action,confirmed=false)=>result(confirmed?'inconsistent':'potential',category,reason,action);
 const exception=rows.find(r=>r.type==='exception'&&r.approved&&r.feature===c.feature&&r.claim===c.id&&r.claimRevision===c.revision);
 if(actual.length&&c.value!==undefined){
  const values=unique(actual.map(a=>String(a.value)));
  if(values.length>1)return gap('contradiction','Conflicting effective values','Verify environment and precedence');
  if(values[0]!==String(exception?.value??c.value)){
   const category=c.type==='spec'?'architecture_deviation':c.type==='document'?'stale_documentation':
    ({contract:'dependency_inconsistency',term:'terminology_inconsistency'})[actual[0].domain]||'contradiction';
   return gap(category,c.key+' = '+values[0],'Review the effective value against the approved source',true);
  }
  if(qa.some(q=>q.feature===c.feature&&actual.every(a=>a.commit&&a.commit===q.commit&&a.text?.trim()===a.key+' = '+a.value))&&plans.some(p=>p.delivered&&p.approved!==false))return result('aligned');
 }
 if(plans.some(p=>p.closed&&p.mergeRejected))return gap('status_inconsistency','Closed despite rejected merge','Verify delivery records');
 if(code.some(r=>r.key===c.key&&c.key&&c.value!==undefined&&r.value!==undefined&&String(r.value)!==c.value))
  return gap('contradiction','A matching constant differs from the requirement','Verify runtime precedence and applicability');
 if(!plans.length)return result('missing_traceability','missing_planning_coverage','No linked story in this snapshot','Verify the plan and requirement mapping');
 if(!code.length)return result('insufficient_evidence',plans.some(p=>p.delivered)?'missing_implementation':'unverified_requirement',
  'No linked implementation evidence','Inspect the current repository and link the implementation');
 if(code.some(a=>a.digest&&code.some(b=>a!==b&&a.digest===b.digest)))return gap('duplication','Repeated source content','Check intentional reuse');
 return result('insufficient_evidence','unverified_requirement','Behaviour or current-head verification is incomplete','Verify the requirement against the current revision');
}
function consolidate(run,r){
 if(!r.category)return;
 const cause=r.status==='inconsistent'?r.rows.find(a=>a.verified&&a.cause&&a.key===r.claim.key):null;
 const id=hash([run.scope.project,run.mode,r.category,cause?[cause.feature,cause.cause,r.claim.key]:r.claim.identity]);
 let f=run.findings.find(x=>x.id===id);
 if(!f){
  const confirmed=r.status==='inconsistent';
  f={id,project:run.scope.project,mode:run.mode,category:r.category,reason:r.reason,action:r.action,benefit:r.benefit,risk:r.risk,alternative:r.alternative,
   confirmed,severity:confirmed?'high':run.mode==='improvement'?'low':'medium',confidence:confirmed?'verified':'needs review',
   requirements:[],features:[],components:[],evidence:[],expected:[],dependencies:[],related:[]};
  run.findings.push(f);
 }
 f.expected=unique([...f.expected,r.claim.expected]);
 f.requirements=unique([...f.requirements,r.claim.feature+':'+r.claim.id]);
 for(const row of r.rows){
  f.features=unique([...f.features,row.feature]);
  f.components=unique([...f.components,...(row.component?[row.component]:[])]);
  f.dependencies=unique([...f.dependencies,...(row.dependencies||[])]);
  f.related=unique([...f.related,...(row.impactIds||[])]);
  if(!f.evidence.some(e=>e.id===row.id&&e.feature===row.feature)){
   const {preview,symbols,imports,...citation}=row;
   f.evidence.push(citation);
  }
 }
 f.revision=hash([version,run.config,run.limits.model,f.expected,f.reason,f.action,f.evidence.map(e=>{
  // File content is the suppression revision. Keep the observed head as a citation.
  if(!e.path)return e;
  const {commit,...material}=e;return material;
 })]);
}
async function step(run,io){
 if(run.status!=='running')return;
 if(io.now()>=run.deadline)return pause(run,'Wall time exhausted');
 const i=run.cursor,pass=passes[run.pass];
 if(pass==='acquire'){
  const data=await io.read();
  if(!data)return;
  acquire(run,data);
 }
 if(pass==='extract'&&i<run.sources.length){
  const source=run.sources[i],key=hash([version,run.config,run.limits.model,source]);
  if(run.cache[key])run.reused++;
  else if(run.limits.model!=='rules'){
   if(run.calls>=run.limits.calls)return pause(run,'Model call budget exhausted');
   run.calls++;
   await io.reserve(run);
   run.cache[key]=await io.extract(source,AbortSignal.timeout(Math.max(1,run.deadline-io.now())));
  }
  extract(run,source,run.cache[key]);run.cursor++;return;
 }
 if(pass==='match'&&i<run.claims.length){
  const claim=run.claims[i],rows=match(run,claim);
  if(rows.some(r=>targeted(r,run.scope.filter)))run.results.push({claim,rows});
  run.cursor++;return;
 }
 if(pass==='match'&&run.mode==='reconciliation'&&run.pair!==null){
  if(!run.pair){
   const groups=new Map();
   for(const [n,c] of run.claims.entries()){
    const key=c.key?'field:'+c.key:c.entity?'entity:'+c.entity:null;
    if(!key)continue;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(n);
   }
   run.groups=[...groups.values()].filter(group=>group.length>1);
   run.pair=[0,1,0];
  }
  const [group,a,b]=run.pair,indices=run.groups[group];
  if(indices){
   const left=run.claims[indices[a]],right=run.claims[indices[b]];
   if(left.id!==right.id||left.feature!==right.feature){
    const sameField=left.key&&left.key===right.key&&left.value!==undefined&&right.value!==undefined;
    const semantic=left.entity&&left.entity===right.entity;
    if((sameField||semantic)&&(!run.scope.filter||[left.id,right.id].includes(run.scope.filter))){
     let conflict=sameField&&left.value!==right.value;
     if(!sameField&&semantic){
      if(left.attribute===right.attribute&&left.semanticValue!=null&&right.semanticValue!=null){
       const [v,u]=normalize(left.semanticValue,left.unit),[w,t]=normalize(right.semanticValue,right.unit);
       conflict=u===t&&v!==w;
      }else{
       const key=hash([version,run.config,run.limits.model,left,right]);
       if(!run.cache[key]){
        if(run.calls>=run.limits.calls)return pause(run,'Model call budget exhausted');
        run.calls++;await io.reserve(run);
        run.cache[key]=await io.judge(left,right,AbortSignal.timeout(Math.max(1,run.deadline-io.now())));
       }else run.reused++;
       conflict=run.cache[key]==='conflicting';
      }
     }
     if(conflict){
      const rows=run.rows.filter(r=>[left,right].some(c=>c.id===r.id&&c.feature===r.feature));
      run.results.push({claim:{...left,identity:[left.identity,right.identity]},rows,status:'potential',comparison:true,
       category:'contradiction',reason:right.expected,action:'Review the two approved sources and applicable exceptions'});
     }
    }
   }
   run.pair=b+1<a?[group,a,b+1]:a+1<indices.length?[group,a+1,0]:[group+1,1,0];return;
  }
  run.pair=null;
 }
 if(pass==='match'&&!run.componentsChecked){
  const files=run.rows.filter(r=>r.type==='implementation'&&r.digest);
  const groups=new Map();
  for(const file of files){
   if(!groups.has(file.digest))groups.set(file.digest,[]);
   groups.get(file.digest).push(file);
  }
  for(const group of groups.values()){
   const row=group[0];
   if(run.scope.filter&&!group.some(x=>x.component===run.scope.filter))continue;
   if(run.mode==='improvement'?group.length<2:!row.requiresScope||row.refs?.some(x=>x.verified)||
    run.results.some(result=>result.rows.some(x=>x.id===row.id&&x.feature===row.feature)))continue;
   run.results.push({claim:{type:'component',id:row.id,feature:row.feature,identity:['component',row.feature,row.id],expected:row.component},rows:group,comparison:true});
  }
  run.componentsChecked=true;
 }
 if(['identify','verify','consolidate'].includes(pass)&&i<run.results.length){
  const r=run.results[i];
  if(pass==='identify'&&!r.status){
   const cacheKey=hash([version,run.mode,r.claim,r.rows]);
   if(run.cache[cacheKey])run.reused++;
   Object.assign(r,run.cache[cacheKey]??=classify(r.claim,r.rows,run.mode));
  }
  if(pass==='identify'&&io.investigate&&run.limits.model!=='rules'&&!r.comparison&&['examined','insufficient_evidence','potential','missing_traceability'].includes(r.status)){
   if(!await require('./investigate.cjs').investigate(run,r,io))return;
  }
  if(pass==='verify'){
   if(r.status==='inconsistent'&&!r.rows.some(a=>a.type==='implementation'&&a.key===r.claim.key&&a.verified&&a.effective&&a.text?.trim()===a.key+' = '+a.value&&a.commit))
    r.status='potential';
   r.examined=true;
  }
  if(pass==='consolidate')consolidate(run,r);
  run.cursor++;return;
 }
 if(pass==='publish'){
  if(!run.results.length)run.limitations=[...(run.limitations||[]),'No checkable claims or components matched. Alignment is unknown.'];
  if(io.now()>=run.deadline)return pause(run,'Wall time exhausted');
  run.findings.sort((a,b)=>Number(b.confirmed)-Number(a.confirmed)||b.features.length-a.features.length);
  for(const f of run.findings){
   const id='finding:'+f.id;
   run.graph.nodes.push({id,title:f.category,type:'finding',version:f.revision});
   for(const row of f.evidence)run.graph.edges.push({from:id,to:row.feature+':'+row.id,relationship:'cites',confirmed:true});
  }
  run.status='completed';run.finished=io.now();
 }
 run.checkpoints.push({pass,cursor:i,calls:run.calls});run.cursor=0;run.pass++;
}
module.exports={start,resume,pause,step,passes,trace,match,classify};

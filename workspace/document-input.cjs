'use strict';
const policy=new (require('node:async_hooks').AsyncLocalStorage)();
function enabled(){return (policy.getStore()??require('./services.cjs').promptContext()?.project?.content?.settings?.summarizeContext)!==false;}
const budgets=require('./profile-capacity.cjs');

// Shorten only reference material in the outgoing copy. Never edit the stored
// source, the response contract, owner decisions or the draft under review.
function references(input){
 const slots=[];
 function add(row,key){
  if(typeof row?.[key]==='string'&&row[key].length>96&&!/\b(must|shall|mandatory|required|forbidden)\b/i.test(row[key]))slots.push({row,key,text:row[key]});
 }
 function sources(rows){
  if(!Array.isArray(rows))return;
  for(const row of rows){
   add(row,'excerpt');add(row,'snippet');
  }
 }
 // An invalid prior attempt is a reference, never the approved version,
 // the current revision, the draft being critiqued or the owner's feedback.
 if(input.key&&/^(thesis|functional|ux)\//.test(input.key))add(input.rejectedDraft,'markdown');
 sources(input.retained?.sources);
 sources(input.reusable);
 sources(input.evidence);
 if(Array.isArray(input.evidence))for(const group of input.evidence)sources(group?.findings);
 for(const rows of [input.upstream,input.local])if(Array.isArray(rows)){
  for(const row of rows){
   if(row?.architecture||/^(functional|technical|ux)\//.test(row?.key))continue;
   add(row,'body');add(row,'summary');
  }
 }
 if(Array.isArray(input.project?.pages))for(const row of input.project.pages)add(row,'body');
 if(Array.isArray(input.ownerReferences))for(const row of input.ownerReferences)add(row,'text');
 return slots;
}
function fitMessages(capacity,messages,format){
 if(!enabled())return messages;
 const target=inputTarget(capacity);
 const size=items=>budgets.estimate({messages:items,format},capacity);
 const initial=size(messages);
 if(initial<=target)return messages;
 const rows=[],slots=[];
 for(const [index,m] of messages.entries()){
  if(m.role!=='user'||typeof m.content!=='string')continue;
  let data;
  try{data=JSON.parse(m.content);}catch{continue;}
  if(!data||typeof data!=='object')continue;
  const fields=references(data.authorized_context?.payload??data);
  if(!fields.length)continue;
  slots.push(...fields);
  rows.push({index,data});
 }
 if(!slots.length)return messages;
 // Search for the largest common excerpt limit that leaves room for the reply.
 // Each candidate is measured with the actual messages and response schema.
 let high=0;
 for(const slot of slots){
  slot.chars=Array.from(slot.text);
  slot.truncated=slot.row.truncated;
  high=Math.max(high,slot.chars.length);
 }
 let best=messages,low=64;
 for(let attempt=0;attempt<10&&low<=high;attempt++){
  const limit=attempt===0?low:Math.floor((low+high)/2);
  for(const {row,key,text,chars,truncated} of slots){
   if(chars.length<=limit){
    row[key]=text;
    if(truncated!==undefined)row.truncated=truncated;
    continue;
   }
   row[key]=chars.slice(0,Math.ceil(limit/2)).join('')+' [excerpt omitted] '+chars.slice(-Math.floor(limit/2)).join('');
   if(truncated!==undefined)row.truncated=true;
  }
  const candidate=messages.slice();
  for(const {index,data} of rows)candidate[index]={...messages[index],content:JSON.stringify(data)};
  const count=size(candidate);
  if(count<=target){
   best=candidate;
   low=limit+1;
   if(target-count<32)break;
  }else{
   if(attempt===0)return count<initial?candidate:messages;
   high=limit-1;
  }
 }
 return best;
}

// Reserve 1.5% extra for template/tokenization differences, independently of
// the provider margin. Re-measure complete serialized requests after each pass.
function inputTarget(cap){
 return require('./inference-orchestrator.cjs').target(cap);
}
const protectedKey=/require|constraint|acceptance|mandatory|decision|permission|contract|schema|validation|instruction|feedback|draft|code|files|rule|auth|criteria|assumption|functional|locked|protected|^source$|^story$|^task$|^data$/i;
const mandatory=/\b(must|shall|only|never|cannot|required|mandatory|forbidden|permitted|allowed|may|should)\b|[A-Z]{1,12}-\d+|^\s*(?:#|\||\x60)/i;
function extract(text,limit){
 if(text.length<=limit)return text;
 const parts=[...new Set(text.split(/(?<=[.!?])\s+|\n+/).filter(Boolean))];
 const keep=parts.map(line=>mandatory.test(line));
 let room=limit-keep.reduce((n,k,i)=>n+(k?parts[i].length+1:0),0);
 for(let i=0;i<parts.length;i++){
  if(keep[i])continue;
  if(parts[i].length<=room){keep[i]=true;room-=parts[i].length+1;}
 }
 const lines=parts.filter((_,i)=>keep[i]);
 if(!lines.length){
  const chars=Array.from(text),half=Math.floor(limit/2);
  return chars.slice(0,half).join('')+' [excerpt omitted] '+chars.slice(-half).join('');
 }
 const summary=lines.join('\n')+' [condensed]';
 return summary.length<text.length?summary:text;
}

// On tight component designs keep the functional register and owner inputs
// verbatim. Replace screen rendering and research metadata with trace IDs.
function componentDigest(data){
 if(!/^technical\/lld\//.test(data?.key)||!data.component?.id||data.locked||data.protected)return false;
 const rules=text=>typeof text==='string'?[...new Set(text.split(/(?<=[.!?])\s+|\n+/).filter(line=>/\b(must|shall|only|never|cannot|required|mandatory|forbidden|permitted|allowed|may|should)\b/i.test(line)))]:[];
 if(!data.project?.locked&&!data.project?.protected&&Array.isArray(data.project?.pages))for(const page of data.project.pages){
  if(page?.locked||page?.protected||typeof page?.body!=='string')continue;
  const summary=rules(page.body).join('\n');
  if(summary.length<page.body.length)page.body=summary;
 }
 for(const group of Array.isArray(data.evidence)?data.evidence:[])if(!group?.locked&&!group?.protected&&Array.isArray(group?.findings))
  group.findings=group.findings.map(row=>row?.evidence_id&&!row.locked&&!row.protected?
   {evidence_id:row.evidence_id,title:row.title,...(rules(row.excerpt).length?{excerpt:rules(row.excerpt).join('\n')}:{})}:row);
 for(const row of [...(Array.isArray(data.upstream)?data.upstream:[]),...(Array.isArray(data.local)?data.local:[])]){
  if(row?.locked||row?.protected)continue;
  if(row?.key==='ux/package'&&!row.architecture?.locked&&!row.architecture?.protected&&Array.isArray(row.architecture?.screenColumns)){
   const a=row.architecture,cols=a.screenColumns;
   const indexes=cols.map((name,i)=>/^(id|requirements|purpose|roles|states|rules|validation|permissions)$/.test(name)?i:-1).filter(i=>i>=0);
   if(indexes.length&&Array.isArray(a.screens)&&a.screens.every(Array.isArray)){
    const constraints=rules(row.body);
    for(const screen of a.screens)for(const field of Array.isArray(screen[cols.indexOf('fields')])?screen[cols.indexOf('fields')]:[]){
     if(Array.isArray(field))for(const x of field)if(x&&typeof x==='object')constraints.push(JSON.stringify(x));
    }
    row.body=[...new Set(constraints)].join('\n');
    a.screens=a.screens.map(s=>indexes.map(i=>s[i]));
    a.screenColumns=indexes.map(i=>cols[i]);
    delete a.fieldOrder;
    if(Array.isArray(a.paths))a.paths=a.paths.filter(p=>p?.kind==='Data flows'||p?.rules||Array.isArray(p?.transitions)&&p.transitions.some(t=>t?.length>2));
   }
  }
  if(/^technical\/(hld|tools|layers)$/.test(row?.key)&&typeof row.body==='string'){
   const lines=row.body.split('\n').filter(l=>l.includes(data.component.id)||l.includes(data.component.name)||/\b(decision|constraint|permissions?|security|authentication|authorization)\b/i.test(l));
   const summary=[...new Set([...lines,...rules(row.body)])].join('\n');
   if(summary&&summary.length<row.body.length)row.body=summary;
  }
 }
 return true;
}

// Prior output is reference material. Retain correction fields verbatim even
// when the surrounding draft has to collapse to a short navigation outline.
const priorKey=/^(previous|prior|rejected)[_-]?draft$/i;
const correction=/correction|instruction|review|feedback|issue|error|fix|requirement|constraint|decision|acceptance|validation|locked|protected/i;
function draftDigest(value,limit){
 if(typeof value==='string'){
  if(value.length<=limit)return value;
  const lines=value.split('\n');
  const required=lines.filter(line=>/^\s*(?:[-*]\s*)?(?:corrections?|review issues?|instructions?|feedback|fix|revise|change requested)\b/i.test(line));
  const headings=lines.filter(l=>/^#{1,4}\s/.test(l)).join('\n');
  return [...new Set([...required,Array.from(headings||value).slice(0,limit).join('')+' [prior draft condensed]'])].join('\n');
 }
 if(!value||typeof value!=='object'||value.locked||value.protected)return value;
 const kept={};
 function preserve(obj,path){
  for(const [key,v] of Object.entries(obj)){
   const name=path.concat(key);
   if(correction.test(key)||v?.locked||v?.protected)kept[JSON.stringify(name)]=v;
   else if(v&&typeof v==='object')preserve(v,name);
  }
 }
 preserve(value,[]);
 const outline=typeof value.markdown==='string'?value.markdown:JSON.stringify(value);
 const result={summary:draftDigest(outline,limit)};
 if(Object.keys(kept).length)result.preserved=kept;
 for(const [key,v] of Object.entries(value))if(correction.test(key)){result[key]=v;delete kept[JSON.stringify([key])];}
 return JSON.stringify(result).length<JSON.stringify(value).length?result:value;
}
// Last pass for reference packets, independent of the calling workflow.
// Keep current instructions, decisions, criteria and executable content intact.
function compactReferences(root,lean){
 if(!root||root.locked||root.protected)return;
 const criteria=new Map();
 if(Array.isArray(root.linkedCriteria))for(const c of root.linkedCriteria)
  if(c?.id&&typeof c.text==='string')criteria.set(c.id,c.text);
 const essential=line=>/\b(must|shall|never|cannot|required|mandatory|forbidden|permitted|allowed|only|decision|constraint|approved|prohibited|blocking|security|permission|authentication|authorization)\b/i.test(line);
 if(Array.isArray(root.evidence))for(const group of root.evidence){
  if(group?.protected||group?.locked||!Array.isArray(group?.findings))continue;
  group.findings=group.findings.map(x=>!x?.evidence_id||x.locked||x.protected||essential(x.excerpt||'')?x:{evidence_id:x.evidence_id});
 }
 const project=root.project;
 if(project&&!project.protected&&!project.locked&&Array.isArray(project.pages)){
  for(const p of project.pages)if(p&&!p.locked&&!p.protected&&typeof p.body==='string')p.body=p.body.split('\n').filter(essential).join('\n');
 }
 // In the final pass retain the approved flows and criteria, and trim
 // secondary architecture prose to decisions, constraints and interfaces.
 const seen=new Map();
 for(const group of ['upstream','local','references','background','documentation']){
  if(!Array.isArray(root[group]))continue;
  for(const row of root[group]){
   if(!row||row.locked||row.protected||typeof row.key!=='string')continue;
   if(lean&&row.architecture&&!row.architecture.locked&&!row.architecture.protected){
    const ux=row.architecture;
    if(Array.isArray(ux.screens)&&ux.screens.every(s=>s&&typeof s==='object'&&!Array.isArray(s)&&!s.locked&&!s.protected)){
     // Close over behavioral information, omitting example values and design IDs.
     const rows=ux.screens.map(s=>{
      const {id,title,device,functionalPages,fields,...behavior}=s;
      if(id&&!/^[a-f0-9]{64}$/i.test(id))behavior.id=id;
      if(!behavior.requirements&&functionalPages)behavior.functionalPages=functionalPages;
      if(Array.isArray(fields))behavior.fields=fields.map(f=>Array.isArray(f)?
        [...f.slice(0,2),...f.slice(2).filter(v=>v&&typeof v==='object'||typeof v==='string'&&essential(v))]:f);
      return behavior;
     });
     ux.screens=rows;
    }
   }
   // QA scenarios remain in the source artifact. For downstream design
   // synthesis carry their criterion and test-path index, not test prose.
   if(lean&&/^technical\//.test(root.key)&&/^technical\/lld\//.test(row.key)&&Array.isArray(row.data)&&
      row.data.every(q=>q?.criterion_id&&q.path&&!q.locked&&!q.protected&&Object.keys(q).every(k=>['criterion_id','path','given','when','then'].includes(k)))){
    row.data=row.data.map(({criterion_id,path})=>({criterion_id,path}));
    if(typeof row.body==='string')row.body=row.body.replace(/^## QA cases\s*\n[\s\S]*?(?=^## |(?![\s\S]))/m,'');
   }
   if(Array.isArray(row.data)&&row.data.length&&row.data.every(c=>c?.id&&criteria.has(c.id)&&criteria.get(c.id)===c.text&&Object.keys(c).length===2)){
    row.criteriaIds=row.data.map(c=>c.id);delete row.data;
   }
   for(const name of ['body','summary']){
    if(typeof row[name]!=='string'||row[name].includes('```'))continue;
    let text=row[name];
    if(lean&&name==='body'&&/^technical\//.test(row.key)){
     const selected=text.split(/(?<=[.!?])\s+|\n+/).filter(line=>essential(line)||/\b(interface|contract|protocol|endpoint|boundary|encrypt|isolation)\b/i.test(line)||root.component?.id&&line.includes(root.component.id));
     if(selected.length)text=selected.join('\n');
    }
    if(name==='summary'&&!row.body&&Object.keys(row).length===2){
     const retained=text.split('\n').filter(essential).join('\n');
     if(retained.length<text.length)row[name]=retained;
     continue;
    }
    if(name==='body'&&row.architecture?.screens&&row.architecture?.paths)text=text.split('\n').filter(essential).join('\n');
    // Some generated prose echoes the serialized request after the answer.
    // Require the ordered envelope fields, never a lone note or JSON block.
    const echo=text.search(/",\s*Note:\s*"[^\n]{0,2000}",\s*current:\s*null,\s*storyBudget:\s*\d+,\s*assumptions:\s*\[/i);
    if(echo>0&&text.slice(echo).includes('sharedGuidance: {')&&text.slice(echo).includes('evidence: [')){
     const tail=text.slice(echo);
     const assumptions=tail.match(/assumptions:\s*(\[.*?\]),\s*sharedGuidance:/i);
     if(assumptions&&!/\n## /.test(tail))text=text.slice(0,echo)+'\nAssumptions: '+assumptions[1];
    }
    const lines=text.split('\n').map(line=>{
     const ac=line.match(/^\s*[-*]?\s*(AC-[\w-]+):\s*(.+)$/);
     if(ac&&criteria.get(ac[1])===ac[2])return ac[1];
     if(line.length<100)return line;
     if(seen.has(line)&&seen.get(line)!==row.key)return '[same as '+seen.get(line)+']';
     seen.set(line,row.key);return line;
    });
    row[name]=lines.join('\n');
   }
  }
 }
}
// A large dependency graph can dominate every generation and review. Prioritize
// the target contract's interfaces and preserve decision and trace statements.
function indexDependencies(root){
 if(!root||root.locked||root.protected||!Array.isArray(root.local))return;
 const contracts=Array.isArray(root.contract?.headings)?root.contract.headings.join(' '):'';
 const terms=new Set(contracts.toLowerCase().match(/[a-z]{5,}/g)??[]);
 for(const row of root.local){
  if(row?.locked||row?.protected||!/^technical\//.test(row?.key)||typeof row.body!=='string')continue;
  if(Array.isArray(row.data)&&row.data.length&&row.data.every(q=>q?.criterion_id&&q.path&&Object.keys(q).length===2)&&
     !/qa|test|stories|work-breakdown/i.test(root.key)){
    row.criteriaIds=row.data.map(q=>q.criterion_id);
    delete row.data;
  }
  const lines=row.body.split(/\n+|(?<=[.!?])\s+/);
  const required=[],ranked=[];
  for(const line of lines){
   if(!line.trim())continue;
   if(/\b(must|shall|never|cannot|required|mandatory|forbidden|only|decision|constraint|approved|prohibited|blocking|permission|authorization)\b|\bAC-[A-Z]+-\d+/i.test(line))required.push(line);
   else ranked.push({line,score:(line.toLowerCase().match(/[a-z]{5,}/g)??[]).filter(t=>terms.has(t)).length});
  }
  const picked=ranked.sort((a,b)=>b.score-a.score).slice(0,2).map(x=>x.line);
  const body=[...new Set([...required,...picked])].join('\n');
  if(body&&body.length<row.body.length)row.body=body;
 }
 for(const row of Array.isArray(root.upstream)?root.upstream:[]){
  const ux=row?.architecture;
  if(!ux||row.locked||row.protected||ux.locked||ux.protected||!Array.isArray(ux.screens))continue;
  if(ux.screens.some(s=>!s||Array.isArray(s)||s.locked||s.protected))continue;
  const columns=[...new Set(ux.screens.flatMap(s=>Object.keys(s)))];
  ux.screenColumns=columns;
  ux.screens=ux.screens.map(s=>columns.map(name=>s[name]??null));
  if(Array.isArray(ux.paths))ux.paths=ux.paths.filter(p=>p?.kind==='Data flows'||p?.rules||p?.locked||p?.protected||p?.transitions?.some?.(t=>t?.length>2));
 }
}
function autoFit(cap,body,active=enabled(),measure=value=>budgets.estimate(value,cap),legacy=false){
 if(!active)return body;
 const target=inputTarget(cap);
 let best=body,size=measure(body);
 if(size<=target)return body;
 const fields=[],updates=[],roots=[],drafts=[];
 function collect(obj,reference=false,depth=0){
  if(!obj||typeof obj!=='object'||depth>40||obj.locked||obj.protected||depth>0&&!obj.upstream&&/^(functional|technical)\//.test(obj.key||''))return;
  for(const [key,value] of Object.entries(obj)){
   if(!legacy&&priorKey.test(key)&&value&&!value.locked&&!value.protected){
    drafts.push({obj,key,value});continue;
   }
   if(key!=='authorized_context'&&(protectedKey.test(key)||!legacy&&correction.test(key)))continue;
   const ref=reference||/^(upstream|local|references|ownerReferences|evidence|reusable|findings|pages|background|approved_?designs|research|attachments|sources|history|examples|context|documentation)$/i.test(key);
   if(typeof value==='string'&&value.length>96&&!/^[\s]*[\[{]/.test(value)&&(/^(excerpt|snippet|background)$/i.test(key)||ref&&/^(body|summary|description|text|content|markdown|notes|overview)$/i.test(key))){
    fields.push({obj,key,value});
   }else if(value&&typeof value==='object')collect(value,ref,depth+1);
  }
 }
 function parse(text,apply){
  if(typeof text!=='string')return;
  let obj;
  try{obj=JSON.parse(text);}catch{
   // In free-form prompts only explicitly delimited reference blocks are optional.
   const blocks=[];
   for(const match of text.matchAll(/<(background|reference|evidence|previous_?draft|prior_?draft|rejected_?draft)>([\s\S]*?)<\/\1>/gi)){
    const value=match[2];
    if(value.length<=96||/[{}\x60]|<\w|<\//.test(value))continue;
    const slot={value,start:match.index+match[1].length+2,length:value.length};
    if(priorKey.test(match[1])){
     if(legacy)continue;
     drafts.push({obj:slot,key:'value',value});
    }else fields.push({obj:slot,key:'value',value});
    blocks.unshift(slot);
   }
   if(blocks.length)updates.push(b=>{
    let next=text;
    for(const slot of blocks)next=next.slice(0,slot.start)+slot.value+next.slice(slot.start+slot.length);
    apply(b,next);
   });
   return;
  }
  const start=fields.length+drafts.length;
  if(!obj?.protected&&!obj?.locked&&Array.isArray(obj?.authorized_context?.messages)){
   for(const msg of obj.authorized_context.messages)if(msg?.role==='user'&&typeof msg.content==='string'){
    let nested;
    try{nested=JSON.parse(msg.content);}catch{continue;}
    const before=fields.length+drafts.length;
    collect(nested);
    if(fields.length+drafts.length>before){roots.push(nested);updates.push(()=>{msg.content=JSON.stringify(nested);});}
   }
  }
  if(obj?.locked||obj?.protected||obj?.authorized_context?.locked||obj?.authorized_context?.protected)return;
  roots.push(obj?.authorized_context?.payload??obj);
  collect(obj);
  if(fields.length+drafts.length>start||['upstream','local','references','background','documentation'].some(k=>Array.isArray(roots.at(-1)?.[k]))||/^technical\/lld\//.test(roots.at(-1)?.key))updates.push(candidate=>apply(candidate,JSON.stringify(obj)));
 }
 body.messages?.forEach((m,i)=>{
  if(m.role==='user')parse(m.content,(b,content)=>{b.messages[i]={...m,content};});
 });
 parse(body.prompt,(b,text)=>{b.prompt=text;});
 if(!updates.length)return body;
 let ratio=1;
 for(let pass=0;pass<9&&size>target;pass++){
  if(!legacy&&pass===8&&drafts.length===0&&!roots.some(r=>/^technical\/lld\//.test(r?.key)))break;
  if(pass===8&&!legacy)for(const {obj,key,value} of drafts)obj[key]=draftDigest(value,320);
  ratio=pass===7?0:ratio*Math.min(.85,target/size);
  for(const {obj,key,value} of fields)obj[key]=extract(value,Math.max(48,Math.floor(value.length*ratio)));
  if(pass===8){
   if(drafts.length){
    const trial={...body,...(body.messages?{messages:body.messages.slice()}:{})};
    for(const update of updates)update(trial);
    if(measure(trial)<=target)return trial;
   }
   if(!roots.map(componentDigest).some(Boolean)&&!drafts.length)break;
  }
  const candidate={...body,...(body.messages?{messages:body.messages.slice()}:{})};
  for(const update of updates)update(candidate);
  const measured=measure(candidate);
  if(measured<size){best=candidate;size=measured;}
 }
 if(size>target&&drafts.length){
  for(const limit of [160,64]){
   for(const {obj,key,value} of drafts)obj[key]=draftDigest(value,limit);
   for(const root of roots)if(/^technical\/lld\//.test(root?.key)&&Array.isArray(root.evidence)){
    for(const group of root.evidence)if(!group?.locked&&!group?.protected&&Array.isArray(group?.findings))
     if(group.findings.every(row=>row?.evidence_id&&!row.locked&&!row.protected)){
      group.evidenceIds=group.findings.map(row=>row.evidence_id);
      group.findings=group.findings.filter(row=>row.excerpt);
     }
   }
   const candidate={...body,...(body.messages?{messages:body.messages.slice()}:{})};
   for(const update of updates)update(candidate);
   const measured=measure(candidate);
   if(measured<size){best=candidate;size=measured;}
   if(size<=target)break;
  }
 }
 if(!legacy&&size>target&&roots.length){
  for(const mode of ['deduplicate','compact','index']){
   for(const root of roots)if(mode==='index')indexDependencies(root);else compactReferences(root,mode==='compact');
   const candidate={...body,...(body.messages?{messages:body.messages.slice()}:{})};
   for(const update of updates)update(candidate);
   const measured=measure(candidate);
   if(measured<size){best=candidate;size=measured;}
   if(size<=target)break;
  }
 }
 return best;
}
module.exports={fitMessages,autoFit,inputTarget,enabled,policy};

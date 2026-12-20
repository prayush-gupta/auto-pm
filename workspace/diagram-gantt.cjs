const {pathToFileURL}=require('node:url');
const {normalize,terms}=require('./diagram-validation.cjs');
const day=86400000, nominal='2001-01-01';
const maxRoadmapDays=3660;
const headingPattern=/\b(?:roadmap|timeline|schedule|delivery plan|implementation phases)\b/i;
const roadmapHeading=heading=>{
  const title=String(heading??'').trim();
  return /^phases$/i.test(title)||headingPattern.test(title);
};
const includes=(span,value)=>(' '+terms(span).join(' ').toLowerCase()+' ').includes(' '+terms(value).join(' ').toLowerCase()+' ');
const grounded=(source,span,label)=>typeof span==='string'&&span.trim()&&source.includes(normalize(span))&&includes(span,label);
const taskLabel=/^[\p{L}\p{N}][\p{L}\p{N} .,()&/'_+-]{0,89}$/u;
const phaseLabel=/^[\p{L}\p{N}][\p{L}\p{N} .,()&/'_:+-]{0,89}$/u;
const safe=(value,pattern)=>typeof value==='string'&&pattern.test(value)&&
  !/\b(?:click|href|link|links|init|javascript)\b|www\./i.test(value);
const idPattern=/^[A-Za-z][A-Za-z0-9_]{0,24}$/;
const dateValue=value=>{
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return null;
  const parsed=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value?parsed:null;
};
const iso=value=>new Date(value).toISOString().slice(0,10);
const words={zero:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,eleven:11,twelve:12};
const dayCounts=span=>[...span.toLowerCase().matchAll(/\b(\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[ -]+(days?|weeks?)\b/g)]
  .map(([,n,unit])=>(words[n]??Number(n))*(unit.startsWith('week')?7:1));
function dates(span){
  const result=[...span.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map(x=>dateValue(x[0]));
  for(const match of span.matchAll(/\b(?:(\d{1,2})\s+([A-Za-z]+)|([A-Za-z]+)\s+(\d{1,2}),?)\s+(\d{4})\b/g)){
    const month=['january','february','march','april','may','june','july','august','september','october','november','december']
      .findIndex(m=>m===String(match[2]??match[3]).toLowerCase()||m.slice(0,3)===String(match[2]??match[3]).toLowerCase())+1;
    if(month)result.push(dateValue(match[5]+'-'+String(month).padStart(2,'0')+'-'+String(match[1]??match[4]).padStart(2,'0')));
  }
  return result.filter(x=>x!==null);
}
function validateDraft(gantt,source,programStart){
  source=normalize(source);
  const counts={source:0,estimate:0},tasks=new Map();
  const evidence=(span,label)=>grounded(source,span,label);
  function timing(field,task,match){
    if(!field||!['source','estimate'].includes(field.provenance))throw Error('Every timing field needs provenance.');
    if(field.provenance==='source'){
      if(!evidence(field.evidence,task.label)||!match(normalize(field.evidence)))throw Error('A sourced timing value does not match the quoted evidence.');
    }else if(typeof field.rationale!=='string'||!field.rationale.trim()||/\n/.test(field.rationale)||field.rationale.length>240)
      throw Error('An estimate needs a single-line rationale.');
    counts[field.provenance]++;
    return field.provenance==='estimate';
  }
  if(!Array.isArray(gantt?.phases)||!gantt.phases.length||gantt.phases.length>15)throw Error('Return grounded roadmap phases.');
  for(const phase of gantt.phases){
    if(!safe(phase.label,phaseLabel))throw Error('A roadmap phase label contains unsupported characters or is too long.');
    if(!evidence(phase.evidence,phase.label))throw Error('A phase is not grounded in the roadmap.');
    if(!Array.isArray(phase.tasks)||!phase.tasks.length)throw Error('A roadmap phase needs at least one grounded task.');
    for(const task of phase.tasks){
      if(typeof task.id!=='string'||!idPattern.test(task.id)||tasks.has(task.id))
        throw Error('A roadmap task identifier is invalid or duplicated.');
      if(!safe(task.label,taskLabel)||!evidence(task.evidence,task.label))
        throw Error('A task is ungrounded in the roadmap.');
      if(typeof task.milestone!=='boolean'||(task.milestone&&!/\b(milestone|go[ -]live|launch|sign[ -]?off|cutover|checkpoint)\b/i.test(task.evidence)))
        throw Error('A milestone lacks explicit source evidence.');
      tasks.set(task.id,task);
    }
  }
  if(tasks.size>15)throw Error('Use at most 15 roadmap tasks.');
  const actualAnchor=dateValue(programStart);
  const explicitDates=[...tasks.values()].filter(t=>t.start?.provenance==='source')
    .map(t=>dateValue(t.start.value)).filter(value=>value!==null);
  const hasCalendar=actualAnchor!==null;
  const anchor=actualAnchor??(explicitDates.length?Math.min(...explicitDates):dateValue(nominal));
  const resolved=new Map(),visiting=new Set();
  function resolve(task){
    if(resolved.has(task.id))return resolved.get(task.id);
    if(visiting.has(task.id))throw Error('Roadmap dependencies contain a cycle.');
    visiting.add(task.id);
    const duration=task.duration?.value;
    if(!Number.isInteger(duration)||duration<0||duration>maxRoadmapDays||(!task.milestone&&duration===0)||(task.milestone&&duration!==0))
      throw Error('Roadmap duration is invalid or ends before it starts.');
    let estimated=timing(task.duration,task,span=>dayCounts(span).includes(duration)||(task.milestone&&/\bmilestone\b/i.test(span)));
    const start=task.start?.value;
    let from;
    if(typeof start==='string'&&start.startsWith('after:')){
      const prior=tasks.get(start.slice(6));
      if(!prior)throw Error('Unknown roadmap dependency for "'+task.label+'": '+start+
        '. Use after: followed by the exact ID of a task included in this Gantt, or use an estimated day offset.');
      estimated=timing(task.start,task,span=>includes(span,prior.label)&&/\b(after|depends on|following|before|once|then)\b/i.test(span))||estimated;
      from=resolve(prior).end;
    }else if(Number.isInteger(start)&&start>=0&&start<=maxRoadmapDays){
      estimated=timing(task.start,task,span=>dayCounts(span).includes(start)&&/\b(start|offset|week|day)\b/i.test(span))||estimated;
      from=anchor+start*day;
    }else{
      from=dateValue(start);
      if(from===null)throw Error('Invalid start for "'+task.label+'". Use a day offset from 0 to '+maxRoadmapDays+', after:taskId, or a full sourced date (YYYY-MM-DD).');
      if(task.start.provenance!=='source'||!evidence(task.start.evidence,task.label)||!dates(normalize(task.start.evidence)).includes(from))
        throw Error('The calendar start for "'+task.label+'" requires a source quote naming the task and giving its full date. Use an estimated day offset or after:taskId when no exact date is stated.');
      counts.source++;
    }
    const end=from+duration*day;
    if(!Number.isFinite(end)||end<from)throw Error('Roadmap end cannot be before start.');
    visiting.delete(task.id);
    const result={from,end,estimated};
    resolved.set(task.id,result);
    return result;
  }
  const lines=['gantt','title DRAFT: indicative timeline','dateFormat YYYY-MM-DD',
    hasCalendar?'axisFormat %Y-%m-%d':'axisFormat Week %W'];
  for(const phase of gantt.phases){
    lines.push('section '+phase.label);
    for(const task of phase.tasks){
      const {from,estimated}=resolve(task);
      lines.push(task.label+(estimated?' (est.)':'')+' : '+(task.milestone?'milestone, ':'')+task.id+', '+iso(from)+', '+task.duration.value+'d');
    }
  }
  return {code:lines.join('\n'),provenance:{...counts,total:counts.source+counts.estimate,nominalAnchor:!hasCalendar,phases:gantt.phases}};
}

async function validateGantt(candidate,source,programStart){
  let result;
  try{result=validateDraft(candidate?.gantt,source,programStart);}
  catch(error){return {kind:'grounding',reason:error.message};}
  try{
    const pele=await import(pathToFileURL(require.resolve('pele/lazy')).href);
    const {svg,links}=await pele.renderAsync('%% auto-diagram id=00000000-0000-4000-8000-000000000000\n'+result.code,{});
    if(!svg.startsWith('<svg')||links?.length)throw Error('Unsafe Gantt rendition.');
    return result;
  }catch(error){return {kind:'syntax',reason:String(error.message).slice(0,500)};}
}

function repairMissingDependencies(candidate){
  const phases=candidate?.gantt?.phases;
  if(!Array.isArray(phases)||phases.some(phase=>!Array.isArray(phase?.tasks)||phase.tasks.some(task=>!task)))return candidate;
  const tasks=phases.flatMap(phase=>phase.tasks);
  const ids=new Set(tasks.map(task=>task.id));
  let index=0;
  return {...candidate,gantt:{phases:phases.map(phase=>({...phase,tasks:phase.tasks.map(task=>{
    const offset=index++*7;
    const start=task.start?.value;
    if(typeof start!=='string'||!start.startsWith('after:')||ids.has(start.slice(6)))return task;
    return {...task,start:{value:offset,provenance:'estimate',evidence:'',
      rationale:'Estimated from task order because the referenced dependency is missing.'}};
  })}))}};
}
function regroupGanttPhases(candidate,source,heading){
  source=normalize(source);
  if(!safe(heading,phaseLabel)||!grounded(source,heading,heading))return candidate;
  const phases=[],fallback={label:heading,evidence:heading,tasks:[]};
  for(const phase of candidate.gantt.phases){
    if(!phase||!safe(phase.label,phaseLabel))return candidate;
    if(grounded(source,phase.evidence,phase.label))phases.push(phase);
    else{
      if(!Array.isArray(phase.tasks)||!phase.tasks.length)return candidate;
      if(!fallback.tasks.length)phases.push(fallback);
      fallback.tasks.push(...phase.tasks);
    }
  }
  return {...candidate,gantt:{phases}};
}
function repairGanttTasks(candidate,source){
  source=normalize(source);
  const lines=source.split('\n');
  const phases=candidate.gantt.phases;
  if(phases.some(phase=>!Array.isArray(phase?.tasks)||phase.tasks.some(task=>!task)))return candidate;
  const tasks=phases.flatMap(phase=>phase.tasks);
  const knownIds=new Set(tasks.map(task=>task.id));
  if(knownIds.size!==tasks.length)return candidate;
  const renamed=new Map();
  tasks.forEach((task,index)=>{
    if(typeof task.id==='string'&&idPattern.test(task.id))return;
    let id='task_'+(index+1);
    while(knownIds.has(id))id+='_';
    knownIds.add(id);
    renamed.set(task.id,id);
  });
  const repaired=phases.map(phase=>({...phase,tasks:phase.tasks.flatMap(task=>{
    if(!safe(task.label,taskLabel))return [];
    const evidence=grounded(source,task.evidence,task.label)?task.evidence:
      lines.find(line=>line.includes(task.label)&&grounded(source,line,task.label));
    if(!evidence)return [];
    const prior=typeof task.start?.value==='string'&&task.start.value.startsWith('after:')?
      renamed.get(task.start.value.slice(6)):undefined;
    return [{...task,evidence,id:renamed.get(task.id)??task.id,
      ...(prior?{start:{...task.start,value:'after:'+prior}}:{})}];
  })})).filter(phase=>phase.tasks.length);
  return repaired.length?{...candidate,gantt:{phases:repaired}}:candidate;
}
module.exports={roadmapHeading,validateGantt,regroupGanttPhases,repairGanttTasks,repairMissingDependencies,dateValue,maxRoadmapDays};

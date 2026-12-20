const {roadmapHeading,validateGantt,regroupGanttPhases,repairGanttTasks,repairMissingDependencies}=require('./diagram-gantt.cjs');
const {diagnosticMessage}=require('./services.cjs');
const {createHash,randomUUID}=require('node:crypto');
const {normalize,terms,validate,validatorVersion}=require('./diagram-validation.cjs');
const digest=text=>createHash('sha256').update(text).digest('hex');
const marker=/^%% auto-diagram id=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const documentText=value=>String(value??'').replace(/\r\n?/g,'\n').replace(/\n$/,'');
const sourceText=value=>normalize(value).split('\n').map(line=>line.trimEnd()).join('\n').trim();
const snapshot=(markdown)=>{
  const text=documentText(markdown),lines=text.split('\n'),sections=[],blocks=new Map(),duplicates=new Set();
  let section,fence,mermaidCount=0;
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(fence){
      if(new RegExp('^ {0,3}'+fence.char+'{'+fence.size+',}\\s*$').test(line)){
        if(fence.mermaid){mermaidCount++;if(section)section.mermaidCount++;}
        const id=fence.mermaid&&marker.exec(lines[fence.start+1]??'')?.[1];
        if(id){
          const code=lines.slice(fence.start+2,i).join('\n');
          const block={id,start:fence.start,end:i+1,code,hash:digest(code),section};
          if(blocks.has(id))duplicates.add(id);
          else blocks.set(id,block);
          section?.blocks.push(block);
        }
        fence=null;
      }
      continue;
    }
    const open=/^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if(open){fence={start:i,char:open[1][0],size:open[1].length,mermaid:open[2].trim()==='mermaid'};continue;}
    const heading=/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if(heading){
      if(section)section.end=i;
      section={heading:heading[1],depth:line.trimStart().match(/^#+/)[0].length,start:i,end:lines.length,blocks:[],mermaidCount:0};
      sections.push(section);
    }
  }
  sections.forEach((item)=>{
    const omitted=new Set(item.blocks.flatMap(b=>Array.from({length:b.end-b.start},(_,i)=>b.start+i)));
    item.source=sourceText(lines.slice(item.start+1,item.end).filter((_,i)=>!omitted.has(i+item.start+1)).join('\n'))
      .replace(/\n{3,}/g,'\n\n');
    item.hash=digest(item.source);
    item.key=digest(JSON.stringify([item.heading,item.hash,sections.filter(s=>s.start<item.start&&s.heading===item.heading).length]));
  });
  for(const [i,item] of sections.entries()){
    if(!roadmapHeading(item.heading))continue;
    const descendants=[];
    for(const child of sections.slice(i+1)){
      if(child.depth<=item.depth)break;
      descendants.push(child);
    }
    item.roadmapSource=[item.heading,item.source,...descendants.flatMap(s=>[s.heading,s.source])].filter(Boolean).join('\n');
    item.roadmapHash=digest(item.roadmapSource);
    item.roadmapEnd=descendants.at(-1)?.end??item.end;
  }
  return {text,lines,sections,blocks,duplicates,mermaidCount};
};

function locate(doc,row,oldSource,threshold){
  const current=doc.blocks.get(row.diagram_id);
  if(current?.section)return current.section;
  if(oldSource){
    const words=new Set(terms(oldSource));
    const matches=doc.sections.map(section=>{
      const candidate=new Set(terms(section.source));
      const shared=[...words].filter(word=>candidate.has(word)).length;
      return {section,score:shared/(new Set([...words,...candidate]).size||1)};
    }).filter(item=>item.score>=threshold).sort((a,b)=>b.score-a.score);
    if(matches[0]&&matches[0].score!==matches[1]?.score)return matches[0].section;
  }
  const matches=doc.sections.filter(section=>section.heading===row.section_heading);
  return matches.length===1?matches[0]:null;
}
const arrow=/\$\s*\\(?:longrightarrow|rightarrow|to)\s*\$|→|--?>/u;
const eligible=s=>arrow.test(s.source)||(s.source.length>=45&&/\b(?:then|after|before|steps?|process|flow|interact\w*|requests?|responds?|sends?|receives?|decision|if|otherwise|lifecycle|states?|transition\w*|entities|relationships?|records?|tables?)\b/i.test(s.source));

function* explicitPaths(source){
  for(const evidence of source.split('\n')){
    const labels=evidence.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/,'').replace(/[.;]$/,'').split(arrow).map(part=>part.trim());
    if(labels.length<2||labels.some(label=>!/^\p{L}[\p{L}\p{N} _&(),./+:%-]{0,95}$/u.test(label)))continue;
    yield {labels,evidence};
  }
}

function explicitFlow(source){
  const nodes=[],edges=[],lines=['flowchart TD'];
  for(const {labels,evidence} of explicitPaths(source)){
    const path=labels.slice(0,15);
    if(nodes.length+path.length>15)continue;
    const ids=path.map(label=>{
      const id='n'+(nodes.length+1);
      nodes.push({id,label,evidence});
      return id;
    });
    for(let i=1;i<ids.length;i++)edges.push({from:ids[i-1],to:ids[i],label:'',evidence});
    lines.push(path.map((label,i)=>ids[i]+'["'+label+'"]').join(' --> '));
  }
  if(nodes.length)return {type:'flowchart',mermaid:lines.join('\n'),nodes,edges,rationale:'Shows paths explicitly written in this section.'};
}

function explicitSequence(source){
  const participants=new Map(),edges=[],messages=[];
  for(const {labels,evidence} of explicitPaths(source)){
    const names=labels.map(label=>label.split(' (',1)[0]);
    if(names.some(name=>!/^\p{L}[\p{L}\p{N} _-]*$/u.test(name)))continue;
    const namesInDiagram=new Set([...participants.keys(),...names]);
    if(namesInDiagram.size>15)continue;
    for(const label of names){
      if(!participants.has(label))participants.set(label,{id:'p'+(participants.size+1),label,evidence});
    }
    for(let index=1;index<names.length;index++){
      const from=participants.get(names[index-1]).id,to=participants.get(names[index]).id;
      const label=labels[index];
      edges.push({from,to,label,evidence});
      messages.push(from+'->>'+to+': '+label);
    }
  }
  if(!edges.length)return;
  const nodes=[...participants.values()];
  const mermaid=['sequenceDiagram',...nodes.map(({id,label})=>'participant '+id+' as '+label),...messages].join('\n');
  return {decision:'diagram',type:'sequenceDiagram',mermaid,nodes,edges,
    rationale:'Shows the order of handoffs explicitly written in this section.'};
}

function documentedDesignPath(source,focus){
  const dataFlow=focus==='product-data-flow';
  const sectionPattern=dataFlow?/\b(?:data[ -]flows?|data[ -]transfers?)\b/i:/\b(?:user[ -]journeys?|user[ -]flows?)\b/i;
  const humanRole=/\b(?:users?|customers?|applicants?|borrowers?|operators?|owners?|reviewers?|admins?)\b/i;
  let relevantSection=false;
  const lines=source.split('\n').filter(line=>{
    if(!arrow.test(line)){
      if(/^#{1,6}\s/.test(line))relevantSection=sectionPattern.test(line);
      return false;
    }
    const path=explicitPaths(line).next().value?.labels;
    if(!path)return false;
    const startsWithHuman=humanRole.test(path[0]);
    return dataFlow?(!startsWithHuman||path.length>=3)&&
      (relevantSection||/\b(?:payload|request|response|record|event|data)\b/i.test(line)):
      relevantSection||startsWithHuman;
  });
  return dataFlow?explicitFlow(lines.join('\n')):explicitSequence(lines.join('\n'));
}
const renderBlock=(id,code)=>['```mermaid','%% auto-diagram id='+id,...code.split('\n'),'```'];
const typeHeader=code=>code?.split('\n')[0].split(' ')[0];

const diagramEnabled=(project,env=process.env)=>Boolean(project)&&env.AUTO_PM_DIAGRAM_PASS==='1';

function configuration(env=process.env){
  const max=Number(env.AUTO_PM_DIAGRAM_LIMIT??3),threshold=Number(env.AUTO_PM_DIAGRAM_SECTION_SIMILARITY??.6);
  if(!Number.isSafeInteger(max)||max<0||max>20||!Number.isFinite(threshold)||threshold<=0||threshold>1)
    throw Error('Invalid diagram pass limits.');
  return {max,threshold,gantt:env.AUTO_PM_DIAGRAM_GANTT==='1'};
}

const diagramFocusTypes={'data-flow':'flowchart','system-interactions':'sequenceDiagram'};
const designHeading=/\b(?:high[ -]level design|data[ -]flows?)\b/i;
function designSection(doc,title){
  const heading=doc.sections.find(section=>/\bhigh[ -]level design\b/i.test(section.heading));
  const root=heading??(designHeading.test(title??'')?doc.sections[0]:
    doc.sections.find(section=>designHeading.test(section.heading)));
  if(!root)return null;
  const sections=[];
  for(const section of doc.sections.slice(doc.sections.indexOf(root))){
    if(section!==root&&!designHeading.test(title??'')&&section.depth<=root.depth)break;
    sections.push(section);
  }
  const source=sections.map(section=>['#'.repeat(section.depth)+' '+section.heading,section.source].filter(Boolean).join('\n')).join('\n\n');
  return {...root,source,hash:digest(source)};
}

async function planDocument({markdown,documentTitle,liveMarkdown,rows=[],loadSource,infer,max=3,threshold=.6,force=false,gantt=false,programStart=null,executionStarted=false,diagramFocus='auto',id=randomUUID}){
  const doc=snapshot(markdown),live=liveMarkdown==null?null:snapshot(liveMarkdown);
  const design=designSection(doc,documentTitle);
  const designFocuses=[['user-journey','sequenceDiagram'],['product-data-flow','flowchart']];
  const designTargets=new Set();
  const requestedType=diagramFocusTypes[diagramFocus];
  if(!live&&rows.some(row=>row.published_mermaid_hash))throw Error('Confirmed Outline read-back is required for refresh.');
  const changes=[],findings=[],edits=new Map(),claimed=new Set(),technicalStories=new Set();
  const headings=[];
  for(const section of doc.sections){
    while(headings.length&&headings.at(-1).depth>=section.depth)headings.pop();
    headings.push(section);
    if(headings.some(item=>/\btechnical\s+(?:user\s+)?stor(?:y|ies)\b/i.test(item.heading)))technicalStories.add(section.key);
  }
  let count=doc.blocks.size;
  const insert=(section,diagramId,code)=>{
    const prior=doc.blocks.get(diagramId),replacement=renderBlock(diagramId,code);
    if(prior)edits.set(diagramId,{start:prior.start,end:prior.end,lines:replacement});
    else{
      if(!edits.has(diagramId))count++;
      edits.set(diagramId,{start:section.start+1,end:section.start+1,lines:['',...replacement,...(doc.lines[section.start+1]===''?[]:[''])]});
    }
  };
  const investigate=async(section,row,oldSource,block,isRoadmap=false,designFocus)=>{
    const targetType=designFocus?designFocuses.find(([focus])=>focus===designFocus)[1]:!row?requestedType:undefined;
    const technicalStory=!isRoadmap&&technicalStories.has(section.key);
    const stepKey='diagram:'+((row?.diagram_id)??section.key)+(designFocus?':'+designFocus:'');
    const propose=(candidate,result)=>{
      const diagramId=row?.diagram_id??id();
      if(!row&&!doc.blocks.has(diagramId)&&!edits.has(diagramId)&&count>=max){
        findings.push({kind:'limit',section:section.heading,diagramId,reason:'Document diagram cap reached.'});
        return;
      }
      insert(section,diagramId,result.code);
      changes.push({id:diagramId,type:candidate.type,section,status:'proposed',action:row?'update':'create',
        code:result.code,grounding:{nodes:candidate.nodes,edges:candidate.edges},
        ...(result.provenance?{provenance:result.provenance}:{}),rationale:candidate.rationale});
    };
    const explicit=!technicalStory&&!targetType&&!isRoadmap&&!block?.code?explicitFlow(section.source):null;
    if(explicit){
      const result=await validate(explicit,section.source);
      if(result.code)return propose(explicit,result);
    }
    const tryDocumentedPath=async()=>{
      if(!designFocus||block?.code)return false;
      const path=documentedDesignPath(section.source,designFocus);
      if(!path)return false;
      const result=await validate(path,section.source);
      if(!result.code)return false;
      propose(path,result);
      return true;
    };
    let candidate,error;
    for(let attempt=0;attempt<=2;attempt++){
      try{candidate=await infer({stepKey,attempt:attempt+1,section:section.source,heading:section.heading,
        roadmap:isRoadmap,programStart:isRoadmap?programStart:null,...(technicalStory?{technicalStory}:{}),
        ...(targetType?{requestedType:targetType,diagramFocus:designFocus??diagramFocus}:{}),
        previous:row?{source:oldSource,mermaid:block?.code}:null,repair:error&&{reason:error.reason,candidate}});}
      catch (failure) {
        if(await tryDocumentedPath())return;
        const reason=failure?.code==='MODEL_LANE_QUARANTINED'?
          'The Ollama model lane is quarantined. Reset the model lane, then retry.':
          'Diagram inference stopped: '+diagnosticMessage(failure).slice(0,300);
        findings.push({kind:'skipped',section:section.heading,diagramId:row?.diagram_id,
          reason:reason+(block?.code?' Existing diagram preserved.':'')});
        return;
      }
      if((candidate?.decision==='none'&&!block?.code)||(designFocus&&['none','no_change','remove'].includes(candidate?.decision))){
        if((technicalStory||designFocus)&&attempt<2){
          error={reason:'Try the smallest supported diagram, including a single documented handoff or transition.'};
          continue;
        }
        if(await tryDocumentedPath())return;
        findings.push({kind:targetType||technicalStory?'no_evidence':'declined',
          section:designFocus&&designHeading.test(documentTitle??'')?documentTitle:section.heading,
          reason:designFocus?(designFocus==='user-journey'?
            'Could not verify a user journey. The diagram needs a documented user-to-product touchpoint.':
            'Could not verify a cross-product data flow. The diagram needs a documented transfer between named products or data stores.'):
            technicalStory?'The technical story did not yield a supported diagram.':
            requestedType?'The model found insufficient evidence for the selected diagram focus.':'The model declined to propose a diagram.'});
        return;
      }
      if(row&&block?.code&&candidate?.decision==='no_change'){
        changes.push({id:row.diagram_id,type:row.diagram_type,section,status:row.status,action:'no_change'});
        return;
      }
      if(row&&block?.code&&candidate?.decision==='remove'){
        changes.push({id:row.diagram_id,type:row.diagram_type,section,status:'proposed',action:'remove'});
        const prior=doc.blocks.get(row.diagram_id);
        if(prior)edits.set(row.diagram_id,{start:prior.start,end:prior.end,lines:[]});
        else if(edits.delete(row.diagram_id))count--;
        return;
      }
      error=candidate?.decision!=='diagram'?{kind:'syntax',reason:candidate?.reason??(candidate?.decision==='no_change'||candidate?.decision==='remove'?'The model tried to modify a diagram that does not exist. Return diagram or none.':'The model returned an unsupported diagram decision.')}:
        isRoadmap?(candidate.type==='gantt'?await validateGantt(repairMissingDependencies(candidate),section.source,programStart):{kind:'syntax',reason:'Return a Gantt or decline.'}):
        targetType&&(candidate.type!==targetType||!Array.isArray(candidate.edges)||!candidate.edges.length||
          candidate.edges.some(edge=>typeof edge?.label!=='string'||(!edge.label.trim()&&designFocus!=='product-data-flow')))?
          {kind:'syntax',reason:'Return the requested diagram type with at least one grounded connection.'}:
        technicalStory&&(!Array.isArray(candidate.edges)||!candidate.edges.length)?
          {kind:'grounding',reason:'A technical story diagram needs at least one grounded connection.'}:
        await validate(candidate,section.source);
      if(error.code)return propose(candidate,error);
      if(error.kind!=='syntax'&&!((isRoadmap||targetType||technicalStory)&&error.kind==='grounding'))break;
    }
    if(await tryDocumentedPath())return;
    if(isRoadmap&&error.reason==='A phase is not grounded in the roadmap.'){
      const regrouped=regroupGanttPhases(candidate,section.source,section.heading);
      const result=await validateGantt(repairMissingDependencies(regrouped),section.source,programStart);
      if(result.code)return propose(regrouped,result);
      candidate=regrouped;
      error=result;
    }
    if(isRoadmap&&['A task is ungrounded in the roadmap.','A roadmap task identifier is invalid or duplicated.'].includes(error.reason)){
      const repaired=repairGanttTasks(candidate,section.source);
      const result=await validateGantt(repairMissingDependencies(repaired),section.source,programStart);
      if(result.code)return propose(repaired,result);
      error=result;
    }
    const type=row?.diagram_type??targetType??candidate?.type;
    findings.push({kind:'failed',section:section.heading,diagramId:row?.diagram_id,reason:error.reason});
    if(row||['flowchart','sequenceDiagram','stateDiagram-v2','erDiagram','gantt'].includes(type))
      changes.push({id:row?.diagram_id??id(),type,section,status:'failed',action:'discard',reason:error.reason});
  };
  for(const row of rows){
    if(row.status==='superseded'||(row.diagram_type==='gantt'&&(!gantt||executionStarted)))continue;
    const old=await loadSource(row.source_snapshot_ref,row);
    const oldSource=typeof old==='string'?old:null;
    let section=locate(doc,row,oldSource,threshold);
    const designFocus=section?.key===design?.key&&section&&designFocuses.find(([,type])=>row.diagram_type===type)?.[0];
    if(designFocus){
      section=design;
      designTargets.add(designFocus);
    }
    if(section&&row.diagram_type==='gantt'&&section.roadmapSource)
      section={...section,source:section.roadmapSource,hash:section.roadmapHash};
    const block=live?.blocks.get(row.diagram_id);
    const addFinding=(status,reason)=>{
      findings.push({kind:status,diagramId:row.diagram_id,section:section?.heading??row.section_heading,reason});
      if(status!==row.status)changes.push({id:row.diagram_id,type:row.diagram_type,section,status,action:'review',reason});
    };
    if(section)claimed.add(section.key);
    if(row.ownership==='human'||row.status==='locked'){
      if(section&&block&&!doc.blocks.has(row.diagram_id))insert(section,row.diagram_id,block.code);
      continue;
    }
    if(doc.duplicates.has(row.diagram_id)||live?.duplicates.has(row.diagram_id)){
      addFinding('conflict','Managed marker occurs more than once.');continue;
    }
    if(!section){addFinding('orphaned','Owning section no longer matches.');continue;}
    if(row.published_mermaid_hash&&(!block||block.hash!==row.published_mermaid_hash)){
      addFinding('conflict',block?'Live diagram code changed.':'Live diagram was removed.');continue;
    }
    if(['conflict','orphaned'].includes(row.status)){
      addFinding(row.status,'Prior finding requires reviewer resolution.');continue;
    }
    const reviewedDraft=row.status==='proposed'&&row.proposed_action==='remove';
    const currentCode=reviewedDraft?null:(row.status==='proposed'?row.proposed_code:null)??block?.code??doc.blocks.get(row.diagram_id)?.code;
    const priorDraft=doc.blocks.get(row.diagram_id);
    if(reviewedDraft&&priorDraft)edits.set(row.diagram_id,{start:priorDraft.start,end:priorDraft.end,lines:[]});
    if(currentCode&&(!priorDraft||priorDraft.code!==currentCode))insert(section,row.diagram_id,currentCode);
    if(!force&&section.hash===row.source_hash&&(row.status!=='failed')){
      if(row.section_key!==section.key||row.section_heading!==section.heading)
        changes.push({id:row.diagram_id,type:row.diagram_type,section,status:row.status,action:'repoint'});
      continue;
    }
    if(row.published_mermaid_hash&&!oldSource&&!designFocus){
      findings.push({kind:'skipped',diagramId:row.diagram_id,section:section.heading,reason:'Previous source revision is unavailable.'});
      continue;
    }
    if(!requestedType||designFocus)await investigate(section,row,oldSource,{code:currentCode},row.diagram_type==='gantt',designFocus);
  }
  if(design){
    claimed.add(design.key);
    for(const [focus] of designFocuses){
      if(designTargets.has(focus))continue;
      if(count>=max){
        findings.push({kind:'limit',section:design.heading,reason:'Document diagram cap reached before the '+(focus==='user-journey'?'user journey':'cross-product data flow')+' could be added.'});
        continue;
      }
      await investigate(design,null,null,null,false,focus);
    }
  }
  if(!requestedType&&gantt&&!executionStarted&&count<max&&rows.every(row=>row.diagram_type!=='gantt')){
    const roadmap=doc.sections.find(section=>section.roadmapSource&&section.roadmapSource.length>=25&&!section.mermaidCount&&!claimed.has(section.key));
    if(roadmap){
      await investigate({...roadmap,source:roadmap.roadmapSource,hash:roadmap.roadmapHash},null,null,null,true);
      for(const section of doc.sections.filter(s=>s.start>=roadmap.start&&s.start<roadmap.roadmapEnd))claimed.add(section.key);
    }
  }
  const priority=section=>requestedType?
    /\b(?:api|data|events?|integrat\w*|interact\w*|services?|systems?|requests?|responses?|sends?|receives?|publish\w*|consum\w*)\b/i.test(section.heading+' '+section.source):
    arrow.test(section.source);
  const sections=[...doc.sections].sort((a,b)=>Number(technicalStories.has(b.key))-Number(technicalStories.has(a.key))||
    Number(priority(b))-Number(priority(a)));
  const registry=new Map(rows.map(row=>[row.diagram_id,row]));
  const canAddFocusedDiagram=section=>(technicalStories.has(section.key)?Boolean(section.source):section.source.length>=25)&&(
    (!claimed.has(section.key)&&!section.mermaidCount)||
    (section.blocks.length>0&&section.mermaidCount===section.blocks.length&&section.blocks.every(block=>{
      const row=registry.get(block.id);
      return row?.ownership==='agent'&&row.status==='published'&&row.diagram_type!==requestedType&&
        row.published_mermaid_hash===block.hash&&!doc.duplicates.has(block.id);
    })));
  for(const section of sections){
    if(section.key===design?.key)continue;
    if(!(requestedType?canAddFocusedDiagram(section):!claimed.has(section.key)&&!section.mermaidCount&&
      (technicalStories.has(section.key)?Boolean(section.source):eligible(section))))continue;
    if(count>=max){
      if(requestedType||technicalStories.has(section.key))findings.push({kind:'limit',section:section.heading,reason:'Document diagram cap reached.'});
      break;
    }
    await investigate(section,null,null,null);
  }
  const patches=[...edits.values()];
  return {markdown:applyEdits(doc.text,patches),patches,changes,findings,validatorVersion};
}

function applyEdits(markdown,patches){
  if(!patches.length)return markdown;
  const lines=documentText(markdown).split('\n');
  for(const {start,end,lines:replacement} of [...patches].sort((a,b)=>b.start-a.start))
    lines.splice(start,end-start,...replacement);
  return lines.join('\n');
}

function reconciliationText(text){
  if(typeof text!=='string'||!text.includes('%% auto-diagram id='))return text;
  const doc=snapshot(text),patches=[...doc.blocks.values()].filter(block=>typeHeader(block.code)==='gantt')
    .map(({start,end})=>({start,end,lines:[]}));
  return applyEdits(text,patches);
}

module.exports={diagramEnabled,reconciliationText,configuration,documentText,snapshot,designSection,planDocument,digest,applyEdits,explicitSequence};

const headings={
  'ux/package':'Screen inventory|Journeys|Wireframes and flows|Important states|Requirement links|Design discretion|Open decisions',
  'thesis/overview':'Vision|Problem and current workflow|Target users|Value and success measures|Scope and non-goals|Open decisions',
  'thesis/dimensions':'Dimensions|Evidence and trade-offs|Open decisions',
  'thesis/features':'Feature register|Prioritization and dependencies|Out of scope',
  'thesis/roadmap':'Phases|Milestones and exit criteria|Dependencies',
  'thesis/competitive-analysis':'Comparison|Evidence limitations and conflicts|Implications',
  'thesis/financial-analysis':'Costs|Revenue and unit economics|Funding and scenarios|Assumptions',
  'functional/overview':'Actors|Journeys|Feature coverage|Glossary',
  'functional/context':'Assumptions|Scope exclusions|UX constraints|Open decisions',
  'functional/features/*':'Actor and trigger|Main flow|Alternate flows|Permissions|Data in and out|Acceptance criteria|Non-goals|Open decisions',
  'technical/hld':'System context|Components|Data flows|Integration boundaries|Open decisions',
  'technical/layers':'Layers and responsibilities|Dependency rules|Trade-offs',
  'technical/lld/*':'Feature traces|Modules and paths|APIs and data|Invariants|Failure modes|Configuration|QA cases|Open decisions',
  'technical/tools':'Configured stack|Tool responsibilities|Licensing and constraints|Decisions',
  'technical/data-model':'Entities and fields|Relationships and invariants|Lifecycle and migrations',
  'technical/api-catalog':'Interfaces|Request and response contracts|Errors and authorization',
  'technical/security':'Trust boundaries|Access and data handling|Verification',
  'technical/deployment':'Configured stack|Deployment sequence|Health and rollback|Open decisions',
  'technical/setup-checklist':'Prerequisites|Setup and verification|Blocking tasks',
  'pm/roadmap':'Phases|Dependencies and blockers|Milestones',
  'pm/openproject-mapping':'Types and statuses|External keys and revisions|Relations',
  'pm/dependencies-risks':'Dependencies|Risk register|Mitigation and ownership',
  'pm/decisions-needed':'Resolved decisions|Blocking decisions|Owners and next actions',
};

const envelope={
  jobs:['develop','qa'],
  developPaths:'src/**/*.py',
  qaPaths:'tests/qa/',
  gate1:'Freezes exact acceptance criterion IDs and text, story revision and repository base SHA.',
  evidence:'QA cases link to criterion IDs and specify setup, action and expected result. Record actual results only after execution.',
  sizing:'One independently verifiable outcome per story, within one execution context.',
};

function contract(key){
  const kind=key.replace(/^(functional\/features|technical\/lld)\/.+$/,'$1/*');
  return {headings:headings[kind]?.split('|')??[],
    ...(kind==='functional/features/*'?{criteria:[{id:'AC-F-###-##',text:'Given <state>, When <action>, Then <observable result>.'}]}:{}),
    ...(kind==='technical/lld/*'?{qaCases:[{criterion_id:'AC-F-###-##',path:'tests/qa/test_example.py',given:'setup',when:'action',then:'expected result'}]}:{})};
}

const string={type:'string',minLength:1};
const strings={type:'array',items:string};
const number={type:'number'};
const boolean={type:'boolean'};
const array=items=>({type:'array',items});
const object=properties=>({type:'object',properties,required:Object.keys(properties)});
const criterion=object({id:string,text:string});
function schema(key){
  const markdown={markdown:string};
  if(key.startsWith('technical/lld/'))return object({
    sections:object(Object.fromEntries(contract(key).headings.map(heading=>[heading,{...string,minLength:1}]))),
    qaCases:array(object({criterion_id:string,path:string,given:string,when:string,then:string})),
  });
  if(['technical/tools','technical/data-model','technical/api-catalog','technical/security','pm/dependencies-risks'].includes(key))return object({
    sections:object(Object.fromEntries(contract(key).headings.map(heading=>[heading,{...string,minLength:1}]))),
  });
  const structured={
    'thesis/features':{features:array(object({name:string,summary:string,priority:string,phase:number}))},
    'technical/hld':{components:array(object({name:string,layer:string,implements:strings,platform:boolean}))},
    'technical/setup-checklist':{tasks:array(object({title:string,steps:string,verification:string,blocking:boolean,blocks:strings}))},
    'pm/work-breakdown.json':{workBreakdown:object({
      epics:array(object({id:string,title:string,feature_ids:strings,phase:number,description:string,labels:strings})),
      stories:array(object({id:string,epic_id:string,title:string,outcome:string,scope:string,excluded:string,
        areas:strings,single_context:{const:true},acceptance_criteria:array(criterion),estimate_points:number,priority:string,depends_on:strings,traces_to:strings})),
      tasks:array(object({id:string,story_id:string,title:string,type:string,assignee_kind:{enum:['human','agent']},
        description:string,definition_of_done:strings,depends_on:strings,component_id:string,estimate_hours:number})),
      milestones:array(object({id:string,title:string,phase:number,includes:strings})),
    })},
  };
  if(key.startsWith('functional/features/'))return object({...markdown,criteria:{...array(criterion),minItems:2}});
  return object(key==='pm/work-breakdown.json'?structured[key]:{...markdown,...structured[key]});
}

// The schema owns the level-two boundaries. Model-generated headings inside
// a field must not split that field or overwrite another required section.
function renderSections(values,headings=Object.keys(values||{})){
 return headings.map(heading=>{
  const raw=values?.[heading];
  const lines=typeof raw==='string'?raw.trim().split(/\r?\n/):[];
  let fence;
  const body=lines.map((line,i)=>{
   const marker=line.match(/^ {0,3}(\x60{3,}|~{3,})/);
   if(marker){
    if(!fence)fence=marker[1];
    else if(marker[1].startsWith(fence))fence=null;
    return line;
   }
   if(fence)return line;
   const h=line.match(/^ {0,3}#{1,2}\s+(.+)$/);
   if(!h)return line;
   const name=h[1].trim().toLowerCase();
   if(i===0&&(name===heading.toLowerCase()||heading==='Feature traces'&&name==='feature traceability'))return '';
   return '### '+h[1];
  }).join('\n').trim();
  return '## '+heading+'\n\n'+(body.replace(/^#{1,6}\s+.*$/gm,'').trim()?body:'');
 }).join('\n\n');
}

function sections(body){
  return new Map([...body.matchAll(/^##[ \t]+(.+)\r?\n([\s\S]*?)(?=^##[ \t]+|(?![\s\S]))/gm)]
    .map(([,heading,content])=>[heading.trim().replace(/\s+/g,' ').toLowerCase(),content.trim()]));
}

function criterionLine(row){return row.id+': '+row.text}
function isQaPath(path){return typeof path==='string'&&/^tests\/qa\/(?:[\w-]+\/)*[\w-]+\.py$/.test(path)}
function validateCriteria(criteria,feature){
  const invalid=message=>Object.assign(Error(message),{code:'INVALID_ACCEPTANCE_CRITERIA'});
  if(!Array.isArray(criteria)||criteria.length<2)throw invalid('Provide at least two acceptance criteria.');
  const ids=new Set();
  for(const row of criteria){
    if(!row||!new RegExp('^AC-'+feature+'-\\d{2,}$').test(row.id)||ids.has(row.id)||
      typeof row.text!=='string'||!/^Given .+?[,;]? When .+?[,;]? Then .+$/i.test(row.text)||
      /[\r\n]|should be intuitive/i.test(row.text))throw invalid('Use unique AC-'+feature+'-01 style IDs and one-line criteria in the format Given <state>, When <action>, Then <observable result>.');
    ids.add(row.id);
  }
}

function validateArtifact(key,body,data,expectedCriteria=[]){
  const parsed=sections(body);
  const missing=contract(key).headings.filter(heading=>!parsed.get(heading.toLowerCase()));
  if(missing.length)throw Object.assign(Error(missing.map(heading=>
    heading==='Feature traces'&&key.startsWith('technical/lld/')?'The draft is missing feature links. In Feature traces, explain which linked features this component implements and how it meets their criteria.':key+' requires a nonempty ## '+heading+' section.').join('\n')),{code:
    key.startsWith('functional/features/')&&missing.length===1&&missing[0].toLowerCase()==='acceptance criteria'
      ?'INVALID_ACCEPTANCE_CRITERIA':'MISSING_ARTIFACT_SECTION'});
  if(key.startsWith('functional/features/')){
    validateCriteria(data,key.split('/').at(-1));
    const lines=parsed.get('acceptance criteria').split(/\r?\n/).map(line=>line.replace(/^\s*[-*]\s+/,'').trim()).filter(Boolean);
    if(lines.length!==data.length||data.some(row=>!lines.includes(criterionLine(row)))){
      throw Object.assign(Error('Markdown and structured acceptance criteria must match exactly.'),{code:'INVALID_ACCEPTANCE_CRITERIA'});
    }
  }
  if(key.startsWith('technical/lld/')){
    const invalid=message=>Object.assign(Error(message),{code:'INVALID_LLD_QA_CASES'});
    if(!Array.isArray(data))throw invalid('Return a structured qaCases array alongside the LLD Markdown.');
    const expectedIds=new Set(expectedCriteria.map(row=>row.id));
    const coveredIds=new Set();
    const issues=[];
    for(const [index,item] of data.entries()){
      const label='qaCases entry '+(index+1);
      if(!expectedIds.has(item?.criterion_id))issues.push(label+' must reference an exact linked criterion_id.');
      else coveredIds.add(item.criterion_id);
      if(!isQaPath(item?.path)){
        issues.push(label+' needs a relative Python path such as tests/qa/test_example.py.');
      }
      const missingFields=['given','when','then'].filter(field=>typeof item?.[field]!=='string'||!item[field].trim());
      if(missingFields.length)issues.push(label+' needs nonempty fields: '+missingFields.join(', ')+'.');
    }
    const uncovered=[...expectedIds].filter(id=>!coveredIds.has(id));
    if(uncovered.length)issues.unshift('LLD qaCases is missing linked criteria: '+uncovered.join(', ')+'.');
    if(issues.length)throw invalid(issues.join('\n'));
  }
}

function validateStories(work,criteriaByFeature,components,budget){
  const invalid=message=>Object.assign(Error(message),{code:'INVALID_WORK_BREAKDOWN_STORIES'});
  if(!Array.isArray(work?.stories)||!work.stories.length)throw invalid('The work breakdown requires executable stories.');
  const covered=new Set();
  const findings=[];
  for(const [index,story] of work.stories.entries()){
    const label=story?.id||'Story '+(index+1);
    if(!Array.isArray(story?.traces_to)){
      findings.push(label+' needs a traces_to array.');
      continue;
    }
    const features=story.traces_to.filter(id=>Object.hasOwn(criteriaByFeature,id));
    const componentTraces=story.traces_to.filter(id=>!Object.hasOwn(criteriaByFeature,id));
    const expected=new Map(features.flatMap(id=>criteriaByFeature[id]).map(row=>[row.id,row.text]));
    const criteria=story.acceptance_criteria;
    const issues=[];
    if(features.length!==1)issues.push('traces_to must include exactly one registered feature ID.');
    else{
      const allowed=components.filter(row=>row.implements.includes(features[0])).map(row=>row.id);
      if(!componentTraces.length||componentTraces.some(id=>!allowed.includes(id))){
        issues.push('traces_to must include only component IDs linked to '+features[0]+
          (allowed.length?' (allowed components: '+allowed.join(', ')+').':'. No component is registered for this feature.'));
      }
    }
    if(story.single_context!==true)issues.push('single_context must be true.');
    const blank=['title','outcome','scope','excluded'].filter(key=>typeof story[key]!=='string'||!story[key].trim());
    if(blank.length)issues.push('Fill in '+blank.join(', ')+'.');
    if(!Array.isArray(story.areas)||!story.areas.length||story.areas.length>4||
      story.areas.some(path=>typeof path!=='string'||!/^src\/(?:[\w-]+\/)*[\w-]+\.py$/.test(path))){
      issues.push('areas must contain one to four relative Python file paths such as src/orders.py.');
    }
    if(!Array.isArray(criteria)||!criteria.length)issues.push('Include at least one approved acceptance criterion.');
    else{
      if(new Set(criteria.map(row=>row?.id)).size!==criteria.length)issues.push('Use each criterion ID at most once per story.');
      for(const [criterionIndex,row] of criteria.entries()){
        if(!expected.has(row?.id))issues.push('Criterion entry '+(criterionIndex+1)+' needs an approved ID from the linked feature.');
        else if(expected.get(row.id)!==row.text)issues.push('Copy the approved text verbatim for '+row.id+'.');
        else covered.add(row.id);
      }
    }
    if(Number.isFinite(budget)&&JSON.stringify(story).length>budget)issues.push('Keep the serialized story within '+budget+' characters, or split it into smaller stories.');
    findings.push(...issues.map(issue=>label+' '+issue));
  }
  for(const row of Object.values(criteriaByFeature).flat()){
    if(!covered.has(row.id))findings.push('Work breakdown is missing story coverage for '+row.id+'.');
  }
  if(findings.length)throw invalid(findings.join('\n'));
}

module.exports={renderSections,contract,schema,envelope,criterionLine,isQaPath,validateArtifact,validateStories};

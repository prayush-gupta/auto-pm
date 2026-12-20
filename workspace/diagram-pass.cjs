const {requireInstalledModel}=require('./agent-models.cjs');
const {hash,projectTransaction}=require('./planning-modes.cjs');
const {diagramEnabled,configuration,documentText,planDocument,applyEdits}=require('./diagram-engine.cjs');
const {types,validatorVersion}=require('./diagram-validation.cjs');
const {maxRoadmapDays}=require('./diagram-gantt.cjs');

const diagramPromptVersion='diagram-structured-v12';
const item=properties=>({type:'object',required:Object.keys(properties),additionalProperties:false,properties});
const string={type:'string'};
const schema=item({
  decision:{type:'string',enum:['diagram','none','no_change','remove']},
  type:{type:'string',enum:[...types,'']},mermaid:string,
  nodes:{type:'array',maxItems:15,items:item({id:string,label:string,evidence:string})},
  edges:{type:'array',items:item({from:string,to:string,label:string,evidence:string})},rationale:string,
});
const timing=item({value:{anyOf:[string,{type:'integer'}]},provenance:{type:'string',enum:['source','estimate']},evidence:string,rationale:string});
const editSchema=item({decision:{type:'string',enum:['diagram','none']},mermaid:string,rationale:string});
const ganttSchema=item({decision:{type:'string',enum:['diagram','none','no_change','remove']},
  type:{type:'string',enum:['gantt','']},rationale:string,gantt:item({phases:{type:'array',
    items:item({label:string,evidence:string,tasks:{type:'array',items:item({
      id:string,label:string,evidence:string,milestone:{type:'boolean'},duration:timing,start:timing,
    })}})}})});
const ganttPrompt='Propose a DRAFT indicative Gantt for this management roadmap. Return structured JSON with at most 15 tasks total. '+
  'Ground phase and task labels in the current section, including during refresh. Copy labels directly from the section. '+
  'For each phase and task, copy a contiguous excerpt from the current section into evidence. The excerpt must contain the entire label. '+
  'Use explicit phase headings when available. You may copy a shorter contiguous phrase from a long heading. '+
  'If tasks are listed without explicit phases, group them under the current section heading or a contiguous phrase copied from it. '+
  'Keep only phases with at least one grounded task. Set milestone to false unless the task excerpt explicitly supports a milestone. '+
  'Use unique identifiers such as task_1 and task_2. Use those exact identifiers in after: dependencies. '+
  'Assume timing is estimated unless a contiguous excerpt names the task and states the exact timing value. '+
  'For each estimate, use provenance "estimate", an empty evidence string, and a short single-line rationale. '+
  'For uncertain starts, use integer day offsets from 0 to '+maxRoadmapDays+'. Assume the first undated task starts at offset 0 and use the source order '+
  'as a scheduling assumption for later undated tasks. Write offsets as JSON numbers, such as 0 or 7. '+
  'Alternatively, use "after:taskId" referencing an earlier task in this output. '+
  'For unknown durations, assume 7 days per task. Use whole days from 1 to '+maxRoadmapDays+', or 0 for an explicitly supported milestone. '+
  'Use an ISO calendar date only with provenance "source" and a verbatim excerpt naming the task and stating its full start date, including day, month and year. '+
  'A project start date anchors offsets. It does not establish a task start date. Treat quarters, half-years, months, years and date windows without an exact task start as estimated timing. '+
  'Before returning the chart, check every after: reference against the included task IDs. Replace missing references with estimated day offsets and a rationale. '+
  'For a repair, check every phase against the current section and replace every unsupported calendar start with an estimated offset or dependency. '+
  'Return none if the current section has no grounded tasks to chart. '+
  'For a prior chart, you may return no_change or remove. JSON only.';
const prompt='Look for a concrete workflow or relationship in the supplied section. '+
  'Propose the smallest useful diagram when the source describes ordered steps, alternate paths, error handling, interactions between actors or services, state transitions, or relationships between entities. '+
  'Use a flowchart for ordered steps or branches, a sequence diagram for interactions, a state diagram for explicit transitions, and an ER diagram for explicit data relationships. '+
  'A partial flow is useful when its steps are supported. Leave out steps or branches that need assumptions. '+
  'Use at most 15 nodes. Use plain flowchart nodes and arrows, participant messages, state transitions, or ER relationships. '+
  'For decision diagram, put raw Mermaid in the mermaid field with no Markdown fences. Match the first line to the type field: '+
  'flowchart starts with "flowchart TD", sequenceDiagram with "sequenceDiagram", stateDiagram-v2 with "stateDiagram-v2", and erDiagram with "erDiagram". '+
  'Include every rendered node and edge and exact source excerpts mentioning the node label or both edge endpoints and its label. '+
  'Use short labels copied from the section. Evidence may span several contiguous lines in that section. '+
  'Do not invent entities, labels or values. Do not include directives, styling, comments, HTML, links or external resources. '+
  'Return none when the source gives no concrete step, transition, interaction, or relationship that can be drawn. '+
  'For a supplied prior diagram, make a targeted edit, return no_change, or propose remove. '+
  'For a repair, correct the syntax error without changing the underlying facts. Return JSON only.';

function diagramInference({broker,settings,model,operation,projectSettings={}}){
  const {id,project_id,kind,inference_actor}=operation;
  return async ({stepKey,attempt,chartEdit=false,...input})=>{
    const editPrompt=input.roadmap?
      'Update the supplied draft Gantt according to the feedback. Preserve unaffected tasks and timing. Return structured JSON with type gantt, unique task IDs, durations in days and starts as integer day offsets or after:taskId. Label changed timing as an estimate with a rationale. Return none if you cannot apply the edit.':
      'Update the supplied Mermaid chart according to the feedback. Keep its diagram type and preserve unaffected content. Return the edited Mermaid or decision none. Use plain syntax without directives, links, HTML, or styling.';
    const requestPrompt=(input.roadmap?ganttPrompt:prompt)+(input.requestedType?
      ' The reviewer selected '+input.requestedType+'. Return a diagram of that exact type, or none if the current section cannot support it. Use the previous diagram only as context.':
      input.previous?.mermaid?'':' No prior diagram exists. Return only diagram or none.')+(input.feedback?
      ' Apply the reviewer feedback as a targeted edit to the previous diagram. Preserve unaffected content. Ground every change in the current section. Return none if the requested edit cannot be supported.':'')+
      (input.diagramFocus==='data-flow'?' Draw how named data moves from a producer through documented processing or storage to a destination. Label every arrow with the data transferred using source wording. Include at least one data transfer.':
       input.diagramFocus==='system-interactions'?' Draw how named systems respond to each other. Show documented requests, events, responses and failure paths as messages in source order. Include at least one message.':
       input.diagramFocus==='user-journey'?' Draw a user journey as a sequence diagram. Search every subsection for a human role interacting with a product or screen. A single documented touchpoint is sufficient. In an explicit arrow path starting with a human role, the next named touchpoint can be used as the message label when the action is unstated.':
       input.diagramFocus==='product-data-flow'?' Draw a cross-product data flow as a flowchart. Search every subsection for a directed handoff between named products or data stores. A single documented transfer is sufficient. Use quoted data or event names as arrow labels when available. For an explicit transfer with no named payload, draw an unlabeled arrow and return an empty edge label.':'')+
      (input.technicalStory?' This section is a technical story. Attempt a diagram of its implementation behavior. Show the documented system handoffs, data transfers, decisions or state changes. A single supported connection is enough. Return none only when the story contains no supported connection.':'');
    const instructions=chartEdit?editPrompt+(input.repair?' Fix this validation error: '+input.repair.reason:''):requestPrompt;
    const payload=chartEdit?{chart:input.previous.chart??input.previous.mermaid,feedback:input.feedback}:input;
    const tuning=require('./execution-settings.cjs').resolve(projectSettings);
    const context=tuning.writerContextTokens,output=Math.min(tuning.writerOutputTokens,context-1024);
    const inputBudget=Math.max(0,context-output-2048);
    const exceedsBudget=content=>require('./profile-capacity.cjs').estimate({prompt:content,system:instructions})>inputBudget;
    let content=JSON.stringify(payload);
    if(exceedsBudget(content)&&payload.repair?.candidate)
      content=JSON.stringify({...payload,repair:{reason:payload.repair.reason}});
    if(exceedsBudget(content))throw Error('Diagram input exceeds the model request budget. Split the source into shorter sections and retry.');
    const result=await broker('chat',{model,format:input.roadmap?ganttSchema:chartEdit?editSchema:schema,stream:false,think:tuning.thinking,
      options:{temperature:tuning.temperature,num_ctx:context,num_predict:output},messages:[{role:'system',content:instructions},{role:'user',content}]},{
      role:'writer',operationId:id,identity:{projectId:project_id,actor:inference_actor,kind,stepKey,attempt},
      beforeDispatch:()=>requireInstalledModel(model,settings()),
    });
    if(result.done_reason==='length')return {decision:'invalid',reason:'Model output reached its limit. Return a shorter structured response.'};
    try{return JSON.parse(result.message?.content);}
    catch{return {decision:'invalid',reason:'Model response was not valid JSON.'};}
  };
}

const readRows=async(db,project,document)=>(await db.query(
  `SELECT registry.*,registry.xmin::text AS write_token,revision.proposal->>'code' AS proposed_code,
    revision.proposal->>'action' AS proposed_action FROM pm_planning.diagram_registry registry
  LEFT JOIN LATERAL (SELECT proposal FROM pm_planning.diagram_revisions WHERE diagram_id=registry.diagram_id
    AND proposal->>'action' IN ('create','update','remove') ORDER BY created_at DESC,revision_hash DESC LIMIT 1) revision ON true
  WHERE registry.project_id=$1 AND registry.document_key=$2 ORDER BY registry.diagram_id`,[project,document])).rows;
const saved=async(db,scope)=>(await db.query(
  'SELECT result FROM pm_planning.diagram_passes WHERE project_id=$1 AND document_key=$2 AND revision_hash=$3',scope)).rows[0]?.result;

async function runDiagramPass(pool,input,deps={}){
  const {projectId,documentKey,sourceSnapshotRef,outlineDocId,operationId,markdown,liveMarkdown,force=false,programStart=null,executionStarted=false,retryOf}=input;
  if(!deps.env)deps={...deps,env:process.env};
  if(!diagramEnabled(projectId,deps.env))
    return {markdown,changes:[],findings:[]};
  const limits=configuration(deps.env);
  if(!deps.retainResults||typeof deps.broker!=='function')throw Error('Diagram planning requires retained broker replay.');
  if(!documentKey||!sourceSnapshotRef||!operationId||typeof deps.loadSource!=='function')
    throw Error('Diagram planning requires a document revision reference and an existing operation.');
  const {rows:[operation]}=await deps.brokerDb.query(
    'SELECT id,project_id,inference_actor,kind FROM pm_planning.operations WHERE id=$1 AND project_id=$2',[operationId,projectId]);
  if(!operation?.inference_actor)throw Error('Diagram operation is outside project scope or lacks an inference owner.');
  const digest=hash([diagramPromptVersion,validatorVersion,deps.model,sourceSnapshotRef,input.documentTitle??null,documentText(markdown),
    liveMarkdown==null?null:documentText(liveMarkdown),limits,force,programStart,executionStarted,
    ...(input.diagramFocus&&input.diagramFocus!=='auto'?[input.diagramFocus]:[]),...(retryOf?[retryOf]:[])]);
  const scope=[projectId,documentKey,digest];
  const fromSaved=result=>({...result,markdown:applyEdits(markdown,result.patches)});
  const prior=await saved(pool,scope);
  if(prior)return fromSaved(prior);
  const rows=await readRows(pool,projectId,documentKey);
  const infer=diagramInference({...deps,operation});
  let requested=false;
  const result=await planDocument({...input,...limits,rows,loadSource:deps.loadSource,
    infer:batch=>{requested=true;return infer({...batch,stepKey:batch.stepKey+':'+digest});}});
  const changes=result.changes.map(({section,...change})=>({...change,sectionKey:section?.key,
    sectionHeading:section?.heading,sourceHash:section?.hash}));
  const output={patches:result.patches,changes,findings:result.findings,validatorVersion};
  if(!requested&&!changes.length)return fromSaved(output);
  return projectTransaction(pool,async db=>{
    await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
    const concurrent=await saved(db,scope);
    if(concurrent)return fromSaved(concurrent);
    if(hash(await readRows(db,projectId,documentKey))!==hash(rows))throw Error('Diagram registry changed while planning. Retry refresh.');
    const current=new Map(rows.map(row=>[row.diagram_id,row]));
    for(const change of changes){
      const row=current.get(change.id);
      const keep=change.action==='review'||change.action==='discard'||change.action==='remove';
      const ref=keep&&row?row.source_snapshot_ref:sourceSnapshotRef;
      const sourceHash=keep&&row?row.source_hash:change.sourceHash;
      await db.query(`INSERT INTO pm_planning.diagram_registry
        (diagram_id,project_id,document_key,outline_doc_id,section_key,section_heading,diagram_type,source_hash,source_snapshot_ref,status,operation_id,validator_version,last_refreshed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
        ON CONFLICT(diagram_id) DO UPDATE SET outline_doc_id=coalesce(excluded.outline_doc_id,diagram_registry.outline_doc_id),
        section_key=excluded.section_key,section_heading=excluded.section_heading,diagram_type=excluded.diagram_type,
        source_hash=excluded.source_hash,source_snapshot_ref=excluded.source_snapshot_ref,status=excluded.status,
        operation_id=excluded.operation_id,validator_version=excluded.validator_version,last_checked_at=now(),last_refreshed_at=now()`,
      [change.id,projectId,documentKey,outlineDocId??null,change.sectionKey??row?.section_key,
        change.sectionHeading??row?.section_heading,change.type,sourceHash,ref,change.status,operationId,validatorVersion]);
      await db.query(`INSERT INTO pm_planning.diagram_revisions(diagram_id,revision_hash,operation_id,source_snapshot_ref,proposal)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[change.id,hash([digest,change]),operationId,ref,change]);
    }
    if(!output.findings.some(f=>f.kind==='skipped'))
      await db.query(`INSERT INTO pm_planning.diagram_passes(project_id,document_key,revision_hash,operation_id,result)
        VALUES ($1,$2,$3,$4,$5)`,[...scope,operationId,output]);
    return fromSaved(output);
  });
}

module.exports={runDiagramPass,diagramPromptVersion,diagramInference};

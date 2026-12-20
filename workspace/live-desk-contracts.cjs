const crypto=require('node:crypto');
const names={op:{observed:'Work item observed',created:'Work item created',updated:'Work item updated',comment:'Comment added',status_changed:'Work item status changed',assignment_changed:'Responsibility changed',relation_changed:'Dependency changed',deleted:'Work item removed'},model:{'output.started':'Generating proposed output','output.delta':'Generating proposed output','output.completed':'Proposed output generated','output.interrupted':'Generation interrupted','output.failed':'Generation failed'},execution:{progress:'Work in progress',queued:'Work queued',started:'Work started',blocked:'Work blocked',awaiting_input:'Answer needed',awaiting_approval:'Approval needed',retrying:'Retrying work',interrupted:'Work interrupted',paused:'Scheduling paused',resumed:'Scheduling resumed',completed:'Work completed',failed:'Work failed',cancelled:'Work cancelled',waiting:'Waiting for local model availability'},agent:{started:'Agent started work',finished:'Agent finished work',failed:'Agent could not finish',disconnected:'Agent disconnected'},tool:{started:'Working on deliverable',completed:'Deliverable operation confirmed',failed:'Deliverable operation failed'},document:{created:'Document drafted',updated:'Document revised',saved:'Document saved'},file:{created:'File created',updated:'File updated',deleted:'File removed',diff:'File changes'},test:{started:'Checking deliverable',completed:'Checks passed',failed:'Checks failed'},clarification:{requested:'Question needs an answer',answered:'Answer received'},approval:{requested:'Version needs approval',resolved:'Review decision recorded'},feedback:{commented:'Comment added',submitted:'Changes requested',applied:'Changes applied',failed:'Changes could not be applied'},command:{requested:'Request submitted',acknowledged:'Request accepted',completed:'Request applied',failed:'Request could not be applied'},blocker:{raised:'Work needs attention',resolved:'Blocker resolved'},artifact:{version:'Deliverable version saved',published:'Deliverable published',approved:'Deliverable approved'},stream:{gap_detected:'Activity history has a gap',recovered:'Activity connection recovered'}};
function title(type){const [group,...rest]=type.split('.');return names[group]?.[rest.join('.')];}
// Deliberately conservative: an unterminated assignment is held until a newline by the streaming guard.
function redact(value){let input=String(value??'');if(input.includes('</think>'))input=input.slice(input.lastIndexOf('</think>')+8);input=input.replace(/<think\b[^>]*>[\s\S]*$/gi,'[non-final content withheld]');return input.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,'[redacted private key]').replace(/\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]+/g,'[redacted]').replace(/\b(?:authorization|api[_ -]?key|access[_ -]?token|password|secret|token)["']?\s*[=:]\s*[^\n]*/gi,'[redacted credential]').replace(/Bearer\s+[^\s"'<>]+/gi,'[redacted credential]');}
function safeText(value,max=2000){if(typeof value!=='string')return '';return redact(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').slice(0,max);}
function identifier(value,required=false){if(value==null&&!required)return null;if(typeof value!=='string'||!value||value.length>200||!/^[\w:./-]+$/.test(value))throw Error('Invalid event reference');return value;}
function validate(raw){
 if(!raw||typeof raw!=='object'||!title(raw.type||''))throw Error('Unsupported event type');
 if(raw.schema_version!==undefined&&raw.schema_version!==1)throw Error('Unsupported event schema');
 if(!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(raw.project_id||''))throw Error('Invalid project');
 const event={event_uid:identifier(raw.event_uid,true),schema_version:1,project_id:raw.project_id,activity_id:identifier(raw.activity_id,true),source:identifier(raw.source,true),type:raw.type,occurred_at:raw.occurred_at||new Date().toISOString()};
 if(!Number.isFinite(Date.parse(event.occurred_at)))throw Error('Invalid event time');
 for(const key of ['epic_id','story_id','execution_id','run_id','agent_id','invocation_id','output_id','work_package_id','session_id','correlation_id','parent_event_id','message_id','tool_call_id','artifact_id'])event[key]=identifier(raw[key]);
 event.severity=['info','warning','error'].includes(raw.severity)?raw.severity:'info';
 event.producer_sequence=raw.producer_sequence??null;if(event.producer_sequence!==null&&(!Number.isSafeInteger(event.producer_sequence)||event.producer_sequence<0))throw Error('Invalid producer sequence');
 event.content_type=['text/plain','text/markdown','text/x-code'].includes(raw.content_type)?raw.content_type:null;
 event.language=raw.language==null?null:identifier(raw.language);
 event.completion_status=['pending','complete','interrupted','failed'].includes(raw.completion_status)?raw.completion_status:null;
 event.artifact_version=raw.artifact_version??null;if(event.artifact_version!==null&&(!Number.isSafeInteger(event.artifact_version)||event.artifact_version<1))throw Error('Invalid artifact version');
 event.chunk_index=raw.chunk_index??null;
 if(event.chunk_index!==null&&(!Number.isSafeInteger(event.chunk_index)||event.chunk_index<0||!event.output_id))throw Error('Invalid output sequence');
 const p=raw.payload||{};
 if(raw.type==='model.output.delta'&&(typeof p.text!=='string'||!event.invocation_id||!event.output_id||event.chunk_index===null))throw Error('Output identity and text required');
 if(/^(clarification|approval)\.requested$/.test(raw.type)&&(!p.action_id||!p.question))throw Error('Action details required');
 const roleTitles={writer:'Drafting project documentation',reviewer:'Reviewing a deliverable',backlog:'Planning work packages',groom:'Refining work packages',develop:'Preparing implementation',remediate:'Preparing corrections',qa_stage_one:'Preparing quality checks',architecture:'Designing project architecture'};
 event.functional={title:raw.source==='ollama'?(roleTitles[raw.agent_id]||'Generating proposed output'):title(raw.type),summary:safeText(p.summary),text:safeText(p.text,16384),content_kind:['text','code','markdown'].includes(p.content_kind)?p.content_kind:'text'};
 if(p.activity_label)event.functional.activity_label=safeText(p.activity_label,200);
 const system=raw.type.startsWith('test.')?'validation':raw.type.startsWith('model.')?'models':{ollama:'models',workspace:'workflow',bootstrap:'workflow',workflow:'workflow',runner:'runner',openproject:'openproject',outline:'documents',validation:'validation'}[raw.source];
 if(system)event.functional.metrics={system};
 if(p.model_name||p.elapsed_ms!==undefined){event.functional.metrics={...event.functional.metrics};if(typeof p.model_name==='string')event.functional.metrics.model=safeText(p.model_name,200);for(const key of ['elapsed_ms','output_tokens','tokens_per_second'])if(Number.isFinite(p[key])&&p[key]>=0)event.functional.metrics[key]=p[key];}
 if(p.document_review){
  const r=p.document_review;
  if(!['reviewing','ready','failed'].includes(r.phase)||![r.reviewed,r.total,r.chunk,r.chunks].every(n=>Number.isSafeInteger(n)&&n>=0)||r.reviewed>r.total||r.chunk>r.chunks)throw Error('Invalid document review progress');
  event.functional.metrics={...event.functional.metrics,system:'models',document_review:{phase:r.phase,reviewed:r.reviewed,total:r.total,chunk:r.chunk,chunks:r.chunks,current_document:safeText(r.current_document,300)}};
 }
 if(p.action_id){event.functional.action_id=identifier(p.action_id,true);event.functional.question=safeText(p.question);event.functional.context=safeText(p.context);}
 if(p.artifact_id){event.functional.artifact_id=identifier(p.artifact_id,true);if(!Number.isSafeInteger(p.artifact_version)||p.artifact_version<1)throw Error('Invalid artifact version');event.functional.artifact_version=p.artifact_version;event.artifact_id??=event.functional.artifact_id;event.artifact_version??=p.artifact_version;}
 if(raw.links!==undefined){if(!Array.isArray(raw.links)||raw.links.length>20)throw Error('Invalid references');event.functional.references=raw.links.map(ref=>{if(!ref||!['project','epic','story','outline_page','code_snippet','diff','document','artifact_version','blocker_question','test_report'].includes(ref.kind))throw Error('Invalid reference kind');return {kind:ref.kind,id:identifier(ref.id,true),label:safeText(ref.label,200),...(ref.version?{version:identifier(String(ref.version),true)}:{})};});}
 return event;
}
function status(type){if(type.startsWith('op.'))return 'completed';if(/\.(failed|interrupted|disconnected|gap_detected)$/.test(type))return 'needs_attention';if(/\.(blocked|awaiting_input|awaiting_approval|requested)$/.test(type))return 'waiting';if(/\.(completed|finished|saved|published|resolved|answered|approved|applied|version)$/.test(type))return 'completed';if(type==='execution.cancelled')return 'cancelled';if(type==='execution.queued')return 'queued';if(type==='execution.paused')return 'paused';return 'active';}
// Never emit an incomplete line: credentials split across any chunk boundary stay private.
function streamGuard(emit,{maxLine=16384}={}){
 let pending='',overflow=false,privateKey=false,credentialValue=false;
 function line(value){
  // A quoted/configuration credential may put its value on the following line.
  if(credentialValue){if(value.trim())credentialValue=false;emit('[redacted credential]\n');return;}
  if(/\b(?:authorization|api[_ -]?key|access[_ -]?token|password|secret|token)["']?\s*[=:]\s*$/i.test(value))credentialValue=true;
  if(privateKey){if(/-----END [^-]*PRIVATE KEY-----/.test(value))privateKey=false;return;}
  if(/-----BEGIN [^-]*PRIVATE KEY-----/.test(value)){privateKey=!/-----END [^-]*PRIVATE KEY-----/.test(value);emit('[redacted private key]\n');return;}
  emit(overflow?'[long line omitted]\n':redact(value));
 }
 return {push(delta){pending+=delta;let at;while((at=pending.indexOf('\n'))>=0){const value=pending.slice(0,at+1);pending=pending.slice(at+1);line(value);overflow=false;}if(pending.length>maxLine){pending='';overflow=true;}},finish(){if(pending||overflow)line(pending);pending='';overflow=false;}};
}
function producerEnvelope(e){const f=e.functional,m=f.metrics||{};return {...e,payload:{...f,model_name:m.model,elapsed_ms:m.elapsed_ms,output_tokens:m.output_tokens,tokens_per_second:m.tokens_per_second,...(m.document_review?{document_review:m.document_review}:{})},links:f.references,functional:undefined};}
module.exports={producerEnvelope,validate,title,status,redact,safeText,streamGuard,hash:text=>crypto.createHash('sha256').update(text).digest('hex')};

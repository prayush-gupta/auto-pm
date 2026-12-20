'use strict';
// Eligibility restrictions must be explicit in this source constraint. Other
// requirements and model rationales cannot turn product behavior into topology.
const capabilityEvidence={
 single_deployment:/\b(?:single|one)\s+(?:deployment|deployable|process|application|unit)\b|\bdeploy\w*\s+(?:as\s+)?(?:one|a single)\b|\bno\b[^.!?]*\b(?:back[- ]?end|servers?|apis?)\b/i,
 distributed:/\bdistributed\b|\bmicroservices?\b|\bmulti[- ](?:service|node)\b/i,
 independent_deployment:/\bindependent(?:ly)?[- ]deploy\w*\b|\bdeploy\w*\b[^.!?]*\bindependent(?:ly)?\b|\bmicroservices?\b/i,
 asynchronous:/\basync(?:hronous(?:ly)?)?\b|\bbackground jobs?\b|\bmessage queues?\b/i,
 eventual_consistency:/\beventual(?:ly)?[- ]consisten\w*\b/i,
 workflow:/\bworkflow\b|\bpipeline\b|\borchestrat\w*\b/i,
 extensible:/\bextensib\w*\b|\bplug[- ]?ins?\b/i,
 isolated_domain:/\bbounded contexts?\b|\bdomain isolation\b|\bisolated domains?\b|\bdomain boundaries\b/i,
 separate_read_write:/\bcqrs\b|\bseparat\w*\b[^.!?]*\bread\b[^.!?]*\bwrite\b|\bread\b[^.!?]*\bwrite\b[^.!?]*\bseparat\w*\b/i,
 event_history:/\bevent sourc\w*\b|\bappend[- ]only\b|\bimmutable events?\b|\bevent histor\w*\b/i,
};
const normalize=value=>String(value).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
function targets(text,catalog){
 const source=' '+normalize(text)+' ';
 const pattern=catalog.entries.filter(entry=>[entry.id,entry.name].some(name=>source.includes(' '+normalize(name)+' '))).map(entry=>entry.id);
 const capability=[...new Set(catalog.entries.flatMap(entry=>entry.capabilities))].filter(id=>capabilityEvidence[id]?.test(text));
 const deployment=[
  ['local',/\blocal(?:ly)?\b|\bon[- ]premis\w*\b/],
  ['cloud',/\bcloud\b/],
  ['hybrid',/\bhybrid\b/],
 ].filter(([,regex])=>regex.test(text.toLowerCase())).map(([id])=>id);
 const serverless=/\bserverless\b/i.test(text);
 const explicit=pattern.length||capability.length||deployment.length||serverless||/\b(?:architecture|deployment|topology|mandatory pattern|backend|back-end|servers?|apis?|network|hosting)\b/i.test(text);
 return {pattern,capability,deployment,serverless,reviewRequired:Boolean(explicit)};
}
function implementation(id,index,text){
 return {id,kind:'implementation_requirement',value:text,known:true,requirementIds:[],sourceConstraintIndexes:[index],rationale:'Preserved source requirement; it does not explicitly restrict architecture patterns or deployment.'};
}
module.exports={targets,implementation};

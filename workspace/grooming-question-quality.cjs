'use strict';
const rules='Source chunks are fragments of evidence, not separate requirement sets. A detail absent from one chunk may be present in another source or a recorded answer. Do not turn chunk coverage observations into owner questions. After reviewing all consolidated evidence, ask only concrete, essential story-level decisions that remain unresolved. Missing implementation details that this story must deliver are work for the developer. Reuse confirmed answers. When both ambiguities and blocking_questions describe the same gap, use the exact same canonical question text in both arrays; do not add paraphrased duplicates. Source IDs and document titles are citation metadata, never ownership scope. Use the current story scope for a story-level question, preserving any explicit business or environment scope supplied by approved requirements.';
function isCoverageObservation(text){
 return /\b(?:(?:this|the|provided|supplied|current)(?:\s+source)?\s+chunk|in\s+(?:a|one|each)\s+chunk)\b/i.test(text)&&/\b(?:(?:does|do)\s+not\s+(?:provide|specify|describe|define|detail)|not\s+(?:(?:clearly|fully|explicitly|sufficiently)\s+)?(?:provided|specified|defined|detailed|described|available|clear)|lack(?:s|ing)?\s+(?:details|information)|no\s+(?:details|information|description))\b/i.test(text);
}
function normalizeSourceScopes(output,storyId){
 const sourceKeys=new Set(['id','title','source_id','source','url','revision','hash']);
 const sourceScope=scope=>scope&&Object.keys(scope).every(k=>sourceKeys.has(k))&&[scope.id,scope.source_id,scope.source].some(value=>/^S\d+$/.test(value||''));
 if(!(output.blocking_questions||[]).some(q=>sourceScope(q.scope)))return output;
 if(!Number.isSafeInteger(storyId)||storyId<1)throw Error('Authoritative story identity required to bind source-only question scopes.');
 return {...output,blocking_questions:output.blocking_questions.map(q=>sourceScope(q.scope)?{...q,scope:{context:'story',story_id:String(storyId)}}:q)};
}
function validate(output,storyId){
 const structured=output.blocking_questions||[],ambiguities=output.ambiguities||[];
 if([...ambiguities,...(output.critical_ambiguities||[]),...structured.map(q=>q.question)].some(isCoverageObservation))throw Error('A source-chunk coverage observation is not an owner question. Review all consolidated evidence and recorded answers; ask only an essential unresolved story-level decision.');
 // These lists represent the same decisions at different levels of detail.
 // Preserve unmatched wording for scoped question classification; do not guess
 // that two paraphrases are equivalent or turn wording differences into a
 // technical failure. Explicit blockers remain essential and prevent readiness.
 const critical=output.critical_ambiguities;
 const aligned={...output,ambiguities:[...new Set([...ambiguities,...(critical||[]),...structured.map(q=>q.question)])],
  ...(critical?{critical_ambiguities:[...new Set([...critical,...structured.map(q=>q.question)])]}:{})};
 return normalizeSourceScopes(aligned,storyId);
}
module.exports={rules,isCoverageObservation,validate,normalizeSourceScopes};

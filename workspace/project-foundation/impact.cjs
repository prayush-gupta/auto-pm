'use strict';
const {reviewedImpact}=require('./lifecycle.cjs');
const {digest}=require('./revision.cjs');

// Render the model's already validated component, gap and decision records.
// This is a pure projection. No generation, approval or database side effects.
function fromManifest(project,manifest){
 const baseline=project.projectFoundation;
 const items=[];
 for(const c of manifest.components){
  const gaps=manifest.foundationRequirements.filter(r=>r.componentId===c.id&&r.discovery!=='not_applicable');
  const previous=baseline.components.find(x=>x.key===c.id);
  const decisions=manifest.decisions.filter(d=>d.componentIds.includes(c.id));
  const stack=[c.technology,c.version].filter(Boolean).join(' ');
  const description=c.name+' · '+stack+' · '+c.responsibility;
  const requirements=gaps.map(r=>r.text);
  const decisionText=decisions.map(d=>d.title+' — '+d.choice);
  const existing=new Set(previous?.requirements||[]);
  // Only an explicit Project-level replacement may retire inherited rules.
  // Feature-local ADR numbers are not globally unique across sibling features.
  const retired=[];
  const supersedes=manifest.patternBinding?.supersedesDecisionId;
  const prior=supersedes&&manifest.projectId===baseline.projectId&&project.id===baseline.projectId&&
   previous?.decisions?.find(d=>d.id===supersedes&&d.title==='Architecture pattern');
  if(prior){
   const profile=JSON.parse(prior.choice);
   const catalog=require('../bootstrap/patterns.cjs').load().catalog;
   for(const part of profile.components){
    if(part.scope!=='system'&&!part.componentIds.includes(c.id))continue;
    const entry=catalog.entries.find(e=>e.id===part.patternId);
    for(const rule of entry?.obligations||[]){
     if(!requirements.includes(rule.text)&&existing.delete(rule.text))retired.push(rule.text);
    }
   }
  }
  const extensions=requirements.filter(r=>!existing.has(r));
  let kind='feature-specific';
  if(previous){
   if(previous.technology&&previous.technology!==c.technology)kind='conflict';
   else if(previous.version&&previous.version!==c.version)kind='modification';
   else if((previous.decisions||[]).some(old=>decisions.some(d=>d.id===old.id&&d.choice!==old.choice)))kind='modification';
   else if(retired.length)kind='modification';
   else if(extensions.length)kind='extension';
   else kind='reuse';
  }else if(gaps.length)kind='addition';
  const checks=manifest.acceptanceCriteria.filter(a=>gaps.some(r=>r.id===a.requirementId));
  const reason=[...decisions.map(d=>d.rationale),...requirements,...retired.map(text=>'Retire superseded requirement · '+text)].join('\n')||c.responsibility;
  const combined=[...new Set([...existing,...requirements])];
  items.push({key:c.id,kind,componentIds:[c.id],technology:c.technology,version:c.version,
   description:[description,...combined,...decisionText].join('\n'),requirements:combined,decisions,
   reason,evidence:[c.id,...gaps.flatMap(r=>[r.id,...r.evidenceIds])],repositories:[project.content?.settings?.repositoryId].filter(Boolean),
   affected:[],implementation:gaps.map(r=>r.remediation||r.text).join('\n')||c.responsibility,
   tests:checks.length?JSON.stringify(checks):'Verify existing and new callers of '+c.name,
   compatibility:previous?'Review existing callers and contracts before release':'New component',
   migration:previous?'Review upgrade from '+previous.description:'No prior component recorded',
   risks:manifest.uncertainties.map(x=>typeof x==='string'?x:JSON.stringify(x)).join('\n')||'Verify the assumptions in the reviewed architecture',
   dependencies:c.dependsOn});
 }
 const material=items.filter(i=>!['reuse','feature-specific'].includes(i.kind));
 const summary=material.length?material.map(i=>i.kind+' · '+i.key).join(', '):'Reuse the existing Project Foundation without changes.';
 const review=reviewedImpact(project,manifest,{summary,items});
 return {...review,projectId:baseline.projectId,manifestHash:digest(manifest)};
}
function markdown(review){
 const {base,summary,items}=review.command;
 return ['# Foundation impact','Current baseline v'+base,summary,...items.map(i=>'## '+i.kind+' · '+i.key+
  '\n'+i.description+'\n\n'+i.reason+'\n\nEvidence — '+i.evidence.join(', ')),
  'Review fingerprint '+review.digest,'```json\n'+JSON.stringify(items,null,2)+'\n```'].join('\n\n');
}
module.exports={fromManifest,markdown};

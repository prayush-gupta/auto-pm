const {hash}=require('./planning-modes.cjs');
const {canonicalInput}=require('./epic-planning-checkpoints.cjs');
const ids=values=>[...new Set(values.filter(value=>value!==undefined&&value!==null))].sort();
function findingIdentity(finding){
  const type=String(finding.type??finding.kind??'UNKNOWN').trim().toUpperCase().replace(/[\s-]+/g,'_');
  return hash([type,ids([...(finding.requirements??[]),finding.requirementKey]),
    ids([...(finding.epics??finding.keys??finding.candidates??[]),finding.epicKey,finding.leftKey,finding.rightKey]),
    ids([...(finding.sourceIds??[]),finding.sourceId]),finding.sectionId??finding.section??null,
    finding.anchorId??(finding.line===undefined?null:[finding.line,finding.kind??null])]);
}
function planFindings(plan){
  const findings=[...(plan.conflicts??[]),...(plan.reviews??[]).map(row=>({...row,type:'SCOPE'})),
    ...(plan.unmapped??[]).map(row=>({type:'UNMAPPED',requirementKey:row.key,reason:row.reason}))];
  return [...new Map(findings.map(row=>{const id=findingIdentity(row);return [id,{...row,id,
    requiredAction:row.kind==='SOURCE_COVERAGE'?'Update the cited approved source or add canonical requirement evidence.':
      row.requirementKey?'Choose a responsible Epic or clarify the requirement scope.':'Review the listed Epic scopes and record a merge or separation decision.'}];})).values()];
}
function attemptDiff(before,after){
  const a=new Map(before.map(row=>[findingIdentity(row),row])),b=new Map(after.map(row=>[findingIdentity(row),row]));
  return {resolved:[...a.keys()].filter(id=>!b.has(id)),unchanged:[...b.keys()].filter(id=>a.has(id)),
    new:[...b.keys()].filter(id=>!a.has(id))};
}
function convergence(previous,plan,inputs){
  const findings=planFindings(plan),inputHash=hash(canonicalInput(inputs));
  const diff=attemptDiff(previous?planFindings(previous):[],findings);
  const blockers=findings.map(row=>row.id).sort();
  const noProgress=Boolean(blockers.length&&previous?.attemptState?.inputHash===inputHash&&
    hash(previous.attemptState.blockers)===hash(blockers));
  return {inputHash,blockers,diff,noProgress,requiredActions:findings.map(({id,requiredAction,...finding})=>
    ({id,requiredAction,finding}))};
}
const business=/\b(?:checkout|payment|loan|credit|disburse\w*|billing|purchase|eligibility|portfolio|customer|invoice|risk)\b/i;
const platform=/\b(?:infrastructure|hosting|deployment|platform architecture|cloud|data residency|encryption|security|data protection|network|observability)\b/i;
const control=/\b(?:data residency|azure region|azure premises|within (?:the )?(?:approved|designated) region|encrypt\w*|at rest|cloud infrastructure|hosting|deployment|pseudonymization|tls)\b/i;
const groupText=g=>[g.title,g.outcome,g.domain,g.inScope].filter(Boolean).join(' ');
function purpose(row){return control.test(row.text)?'PLATFORM_CONTROL':'UNCLASSIFIED';}
function excluded(row,g){
  if(!g.outOfScope||purpose(row)!=='PLATFORM_CONTROL')return false;
  const criterion=/encrypt|tls|at rest/i.test(row.text)?/security|encrypt|tls/i:/hosting|infrastructure|deployment|cloud|residency/i;
  return criterion.test(g.outOfScope);
}
function scopeFit(row,g){return purpose(row)==='PLATFORM_CONTROL'&&
  (excluded(row,g)||business.test(groupText(g))&&!platform.test(groupText(g)))?'INCOMPATIBLE':'REVIEW';}
function eligible(row,g){
  if(excluded(row,g)||purpose(row)!=='PLATFORM_CONTROL'||!platform.test(groupText(g))||business.test(groupText(g)))return false;
  if(/encrypt|tls|at rest/i.test(row.text))return /security|encrypt|protect/i.test(groupText(g));
  return /hosting|infrastructure|architecture|deployment|cloud|residency/i.test(groupText(g));
}
function inspect(plan){
  const findings=[];
  const owners=new Map();
  const push=(type,requirements,epics,reason,before)=>findings.push({
    id:findingIdentity({type,requirements,epics}),type,requirements,epics,reason,before,
  });
  for(const g of plan.groups)for(const key of g.requirementKeys){
    const matches=owners.get(key)??[];
    matches.push(g);owners.set(key,matches);
  }
  for(const r of plan.requirements){
    const assigned=owners.get(r.key)??[];
    if(!assigned.length)push('UNMAPPED',[r.key],[],'No primary owner',null);
    else if(assigned.length>1)push('OWNERSHIP_CONFLICT',[r.key],assigned.map(g=>g.key),'Multiple primary owners',assigned.map(g=>g.key));
    else if(scopeFit(r,assigned[0])==='INCOMPATIBLE')push('OWNERSHIP',[r.key],[assigned[0].key],
      'Platform control assigned to a business scope with no stated platform responsibility',assigned[0].key);
  }
  for(const r of plan.reviews??[])push('SCOPE',[],r.keys??[],r.reason,r);
  return findings;
}
function score(findings){return {material:findings.length,unmapped:findings.filter(r=>r.type==='UNMAPPED').length,
  ownership:findings.filter(r=>r.type.startsWith('OWNERSHIP')).length};}
function correctPlan(input,{coverageRegressions=()=>0}={}){
  let plan=structuredClone(input);
  const initial=inspect(plan);
  const revisions=[{round:0,plan:structuredClone(plan),findings:initial,metrics:score(initial)}];
  const records=[],resolved=new Set(),history=new Set([hash(plan.groups.map(g=>[g.key,[...g.requirementKeys].sort()]))]);
  let termination='ROUND_LIMIT';
  for(let round=1;round<=2;round++){
    const before=inspect(plan),next=structuredClone(plan),attempts=[];
    for(const finding of before.filter(item=>['OWNERSHIP','UNMAPPED'].includes(item.type))){
      const row=next.requirements.find(r=>r.key===finding.requirements[0]);
      let targets=next.groups.filter(g=>eligible(row,g));
      // An explicit provisioning obligation can distinguish infrastructure setup from data protection.
      if(/^\W*(?:infrastructure provisioning|provision |deploy )/i.test(row.text)){
        const provisioning=targets.filter(g=>/infrastructure|provisioning|deployment setup/i.test(groupText(g)));
        if(provisioning.length)targets=provisioning;
      }
      if(targets.length!==1||!row.evidence?.length||targets[0].key===finding.before)continue;
      const target=targets[0];
      for(const g of next.groups)g.requirementKeys=g.requirementKeys.filter(key=>key!==row.key);
      target.requirementKeys.push(row.key);
      next.unmapped=next.unmapped.filter(item=>item.key!==row.key);
      attempts.push({findingId:finding.id,round,type:finding.type,requirementIds:[row.key],epicIds:[...finding.epics,target.key],
        before:finding.before,after:target.key,rationale:'The cited platform control has one compatible draft scope and the prior owner lacks that responsibility.',
        sourceReferences:row.evidence.map(({sourceId,section,line,text,excerpt})=>({sourceId,section,line,excerpt:excerpt??text})),
        remainingUncertainty:'Scope comparisons involving changed owners require review.'});
    }
    if(!attempts.length){termination='NO_SAFE_CORRECTION';break;}
    const after=inspect(next),beforeIds=new Set(before.map(item=>item.id)),afterIds=new Set(after.map(item=>item.id));
    const newlyIntroduced=after.filter(item=>!beforeIds.has(item.id)).map(item=>item.id);
    const reappeared=newlyIntroduced.filter(id=>resolved.has(id));
    const coverage=coverageRegressions(plan,next);
    const signature=hash(next.groups.map(g=>[g.key,[...g.requirementKeys].sort()]));
    const accepted=after.length<before.length&&!newlyIntroduced.length&&!coverage&&!history.has(signature);
    records.push(...attempts.map(record=>({...record,validation:accepted&&!afterIds.has(record.findingId)?'RESOLVED':'REJECTED'})));
    revisions.push({round,plan:next,findings:after,metrics:score(after),diff:attemptDiff(before,after),coverageRegressions:coverage,newlyIntroduced,reappeared,accepted});
    if(!accepted){termination='NON_CONVERGENCE';break;}
    for(const item of before)if(!afterIds.has(item.id))resolved.add(item.id);
    history.add(signature);plan=next;
  }
  const affected=[...new Set(records.filter(record=>record.validation==='RESOLVED').flatMap(record=>record.epicIds))];
  if(affected.length)plan.reviews=[...(plan.reviews??[]),{keys:affected,reason:'Revalidate scope comparisons after requirement transfers.'}];
  const findings=inspect(plan);
  const known=new Set((plan.conflicts??[]).filter(item=>item.requirementKey).map(item=>item.requirementKey));
  plan.conflicts=[...(plan.conflicts??[]),...findings.filter(f=>f.type!=='SCOPE'&&!known.has(f.requirements[0]))
    .map(f=>({kind:f.type,requirementKey:f.requirements[0],reason:f.reason}))];
  return {...plan,correction:{termination,records,revisions,remaining:findings}};
}
const materialScope=(group,requirements)=>hash(group.requirementKeys.map(key=>{
  const row=requirements.find(item=>item.key===key);
  return [key,row?.revision??null];
}).sort());
function sizeWarning(count,threshold=Number(process.env.AUTO_PM_EPIC_STORY_WARNING??50)){
  if(!Number.isInteger(count)||!Number.isInteger(threshold)||threshold<1||count<threshold)return null;
  return {count,threshold,message:'Review whether this Epic contains independent outcomes, whether scope and ownership remain coherent, and whether splitting would improve delivery.'};
}
module.exports={correctPlan,materialScope,sizeWarning,purpose,scopeFit,findingIdentity,planFindings,attemptDiff,convergence};

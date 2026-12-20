const {createHash}=require('node:crypto');

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const lockedStates=new Set(['creating','created','cancelled','superseded']);
const normalized=value=>value.normalize('NFC').trim().replace(/\s+/g,' ');
function meaningfulText(value,max){
  if(typeof value!=='string'||!value.trim()||value.length>max)throw Error('Invalid story text');
  return normalized(value);
}

function candidateStatus(classification,source,plan,initiativeKey){
  if(classification==='documentation_only')return 'documentation_only';
  if(!['new_development','existing_development','unclear'].includes(classification))
    throw Error('Invalid initiative classification');
  if(classification!=='new_development')return 'in_review';
  const verified=plan?.id&&plan.revision&&plan.hash&&plan.url&&source?.url&&
    plan.projectId===source.projectId&&plan.initiativeKey===initiativeKey&&
    plan.sourceUrl===source.url&&source.planUrl===plan.url;
  return verified?'in_review':'waiting_for_dev_plan';
}

function signature(item){
  return hash([normalized(item.title),normalized(item.statement),[...item.dependsOn].sort()]);
}

// New keys are supplied by the durable allocator. Model-local IDs exist only for reference resolution.
function validatePlan({previous=[],proposals,allocatedKeys=[],sourceIds}){
  if(!Array.isArray(proposals))throw Error('Missing story proposals');
  const prior=new Map(previous.map(item=>[item.key,item]));
  const batchSize=proposals.filter(proposal=>!lockedStates.has(prior.get(proposal.key)?.state)).length;
  if(batchSize<3||batchSize>12)throw Error('A batch must contain 3–12 editable story proposals');
  const sources=new Set(sourceIds);
  const references=new Map();
  const used=new Set();
  let nextKey=0;
  const items=proposals.map((proposal,index)=>{
    const {key,tempId}=proposal;
    if(Boolean(key)===Boolean(tempId))throw Error('Provide one story key or temporary ID');
    if(key&&!prior.has(key))throw Error('Unknown story key');
    if(tempId&&(typeof tempId!=='string'||!/^[a-zA-Z][\w-]{0,79}$/.test(tempId)||prior.has(tempId)))
      throw Error('Invalid temporary story ID');
    const resolved=key||allocatedKeys[nextKey++];
    if(typeof resolved!=='string'||(!key&&prior.has(resolved))||used.has(resolved)||references.has(key||tempId))
      throw Error('Missing or duplicate allocated story key');
    references.set(key||tempId,resolved);
    used.add(resolved);
    return {proposal,key:resolved,seq:index+1};
  });
  if(nextKey!==allocatedKeys.length)throw Error('Incorrect story key reservation count');
  const result=items.map(({proposal,key,seq})=>{
    const {readiness,missingInfo,sourceDocIds,dependsOn}=proposal;
    const old=prior.get(key);
    const isLocked=lockedStates.has(old?.state);
    if(!['ready','blocked'].includes(readiness)||!Array.isArray(dependsOn)||
      !Array.isArray(sourceDocIds)||!sourceDocIds.length||
      sourceDocIds.some(id=>!sources.has(id)&&!(isLocked&&old.sourceDocIds?.includes(id))))
      throw Error('Invalid story readiness, dependencies or source references');
    const dependencies=dependsOn.map(ref=>references.get(ref));
    if(dependencies.some(ref=>!ref||ref===key)||new Set(dependencies).size!==dependencies.length)
      throw Error('Invalid story dependency');
    const item={key,seq,title:meaningfulText(proposal.title,180),statement:meaningfulText(proposal.statement,4000),
      readiness,missingInfo:readiness==='blocked'?meaningfulText(missingInfo,2000):null,
      sourceDocIds:[...new Set(sourceDocIds)],dependsOn:dependencies,
      state:isLocked?old.state:readiness==='ready'?'pending':'blocked'};
    item.hash=signature(item);
    if(isLocked){
      if(item.hash!==signature(old)||seq!==old.seq||readiness!==old.readiness||item.missingInfo!==old.missingInfo)
        throw Error('Locked story changed: '+key);
      return {...old,hash:item.hash};
    }
    return item;
  });
  for(const item of previous)if(lockedStates.has(item.state)&&!used.has(item.key))
    throw Error('Locked story removed: '+item.key);
  const graph=new Map(result.map(item=>[item.key,item.dependsOn]));
  const visited=new Set(),visiting=new Set();
  function visit(key){
    if(visiting.has(key))throw Error('Cyclic story dependency');
    if(visited.has(key))return;
    visiting.add(key);
    for(const dependency of graph.get(key))visit(dependency);
    visiting.delete(key);
    visited.add(key);
  }
  for(const key of graph.keys())visit(key);
  return result;
}

function selectStories(items,selections){
  if(!Array.isArray(selections)||!selections.length)throw Error('Select at least one story');
  const selected=new Set(selections.map(entry=>entry.key));
  if(selected.size!==selections.length)throw Error('Duplicate story selection');
  const byKey=new Map(items.map(item=>[item.key,item]));
  return selections.map(({key,dependencyOverride,blockedOverride,reason})=>{
    const item=byKey.get(key);
    if(!item||!['pending','blocked'].includes(item.state))throw Error('Story cannot be selected: '+key);
    const missing=item.dependsOn.filter(dep=>!selected.has(dep)&&
      !['creating','created'].includes(byKey.get(dep)?.state)).sort();
    if((dependencyOverride===true)!==Boolean(missing.length))throw Error('Explicit dependency override must match missing prerequisites');
    if((blockedOverride===true)!==(item.readiness==='blocked'))throw Error('Explicit blocked override must match readiness');
    return {key,itemHash:signature(item),missingDependencyKeys:missing,
      dependencyOverride:Boolean(missing.length),blockedOverride:blockedOverride===true,
      reason:missing.length||blockedOverride===true?meaningfulText(reason,2000):null};
  });
}

function carryApprovals(items,previousApprovals){
  const byKey=new Map(items.map(item=>[item.key,item]));
  const carried=[];
  for(const approval of previousApprovals){
    const item=byKey.get(approval.key);
    if(!item||!['pending','blocked'].includes(item.state)||signature(item)!==approval.itemHash)continue;
    const missing=item.dependsOn.filter(key=>!['creating','created'].includes(byKey.get(key)?.state)).sort();
    if((item.readiness==='blocked')!==approval.blockedOverride)continue;
    if(JSON.stringify(missing)!==JSON.stringify(approval.missingDependencyKeys))continue;
    if(Boolean(missing.length)!==approval.dependencyOverride)continue;
    carried.push({...approval,source:'carried_forward',carriedFromApprovalId:approval.id,id:undefined});
  }
  return carried;
}

module.exports={candidateStatus,validatePlan,selectStories,carryApprovals,signature};

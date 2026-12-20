'use strict';
const {parse,replace,hash,render,manualFacts}=require('./page.cjs');
const HEADING='Synthesized Epic context';
const split=text=>parse(text||'',HEADING);
const scope=text=>split(text).source;
const conflict=message=>Object.assign(Error(message),{status:409,code:'EPIC_CONTEXT_CHANGED'});
function create({repo,service,tracker,projectId}){
 async function read(id){const e=await tracker('GET','/api/v3/work_packages/'+id);if(e.id!==Number(id)||e._links?.type?.title?.toLowerCase()!=='epic'||Number(e._links?.project?.href?.split('/').pop())!==Number(projectId)||!Number.isSafeInteger(e.lockVersion))throw Error('Epic identity or project changed');return e;}
 async function observe(id,{decisions}={}){
  if(decisions)await service.decisions(id,decisions);
  const epic=await read(id),parsed=split(epic.description?.raw),sourceHash=hash([epic.subject,parsed.source]);
  // Original scope is an independent immutable input, never generated context.
  const scopeVersion=await repo.put('epic-original-scope',String(id),{subject:epic.subject,source:parsed.source,sourceHash});await repo.set('epic-original-scope:'+id,scopeVersion.id);
  const prior=await repo.head('epic:'+id);
  if(parsed.context===null){if(prior)await repo.invalidate(prior.id);return {epic,scope:parsed.source,sourceHash,accepted:null,stale:true};}
  const contextHash=hash(parsed.context);
  if(!prior||prior.contextHash!==contextHash){
   const accepted=await repo.put('epic',String(id),{scope:parsed.source,sourceHash,scopeVersion:scopeVersion.id,context:parsed.context,contextHash,facts:manualFacts(parsed.context),pageVersions:prior?.pageVersions||[],decisions:prior?.decisions||[],decisionVersion:prior?.decisionVersion||null,method:'manual',previous:prior?.id||null,trackerRevision:epic.lockVersion},[scopeVersion.id,...(prior?.pageVersions||[]),...(prior?.decisionVersion?[prior.decisionVersion]:[])]);await repo.set('epic:'+id,accepted.id);const head=await repo.head('epic:'+id);return {epic,scope:parsed.source,sourceHash,accepted:head,stale:head.stale};
  }
  const stale=prior.stale||prior.sourceHash!==sourceHash;if(stale)await repo.invalidate(prior.id);return {epic,scope:parsed.source,sourceHash,accepted:prior,stale};
 }
 async function propose({id,pageIds,decisions=[]}){
  const o=await observe(id),synthesis=await service.epic({id,scope:o.epic.subject+'\n'+o.scope,pageIds,decisions,accept:false});
  const context=render(synthesis.facts)+(decisions.length?'\n\n### Approved and proposed decisions\n\n'+decisions.map(d=>'- '+JSON.stringify(d)).join('\n'):'');
  const p=await repo.put('epic-proposal',String(id),{epicId:Number(id),context,contextHash:hash(context),sourceHash:o.sourceHash,expectedVersion:o.epic.lockVersion,documentHash:hash(o.epic.description?.raw||''),synthesis:synthesis.id,previous:o.accepted?.id||null},[synthesis.id]);
  return {proposalId:p.id,epicId:Number(id),previousContext:split(o.epic.description?.raw).context,proposedContext:context};
 }
 async function apply(proposalId){
  const p=await repo.get(proposalId);if(p?.kind!=='epic-proposal')throw Error('Unknown Epic context proposal');const epic=await read(p.epicId);
  if(epic.lockVersion!==p.expectedVersion||hash(epic.description?.raw||'')!==p.documentHash)throw conflict('Epic changed since refresh began. Review a new proposal.');
  const synthesis=await repo.get(p.synthesis);for(const version of synthesis.pageVersions){const page=await repo.get(version),o=await service.observe(page.pageId);if(o.stale||o.accepted?.id!==version)throw conflict('Page context changed; review a new Epic context proposal.');}
  const desired=replace(epic.description?.raw||'',p.context,HEADING),written=await tracker('PATCH','/api/v3/work_packages/'+epic.id,{lockVersion:epic.lockVersion,description:{raw:desired}});
  if(written.id!==epic.id||split(written.description?.raw).context!==p.context||hash([written.subject,scope(written.description?.raw)])!==p.sourceHash)throw conflict('Epic context publication did not verify');
  const scopeVersion=await repo.head('epic-original-scope:'+epic.id);
  const accepted=await repo.put('epic',String(epic.id),{...synthesis,kind:'epic',owner:String(epic.id),context:p.context,contextHash:p.contextHash,sourceHash:p.sourceHash,scopeVersion:scopeVersion.id,method:'generated',proposal:proposalId,trackerRevision:written.lockVersion,previous:p.previous},[...synthesis.dependencies,scopeVersion.id]);await repo.set('epic:'+epic.id,accepted.id);await repo.queue();return accepted;
 }
 async function confirm(id,expectedVersion){const o=await observe(id);if(!o.accepted||o.epic.lockVersion!==expectedVersion)throw conflict('Epic changed; reload before confirming');const currentScope=await repo.head('epic-original-scope:'+id),deps=[];for(const dependency of o.accepted.dependencies){if((await repo.get(dependency)).kind!=='epic-original-scope')deps.push(dependency);}deps.push(currentScope.id);const accepted=await repo.put('epic',String(id),{...o.accepted,stale:false,scope:o.scope,sourceHash:o.sourceHash,scopeVersion:currentScope.id,method:'confirmed',previous:o.accepted.id,confirmationRevision:expectedVersion},deps);await repo.set('epic:'+id,accepted.id);return accepted;}
 return {read,observe,propose,apply,confirm};
}
module.exports={HEADING,split,scope,create};

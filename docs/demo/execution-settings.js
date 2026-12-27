(function(root){
 const fields=[
  ['contextTokens','Default context tokens',65536,4096,262144],
  ['writerContextTokens','Writer context tokens',131072,4096,262144],
  ['reviewContextTokens','Reviewer context tokens',131072,4096,262144],
  ['architectureContextTokens','Foundation context tokens',16384,4096,262144],
  ['revisionContextTokens','Revision context tokens',131072,4096,262144],
  ['outputTokens','Default maximum output tokens',16384,256,65536],
  ['writerOutputTokens','Writer maximum output tokens',32768,256,65536],
  ['reviewOutputTokens','Reviewer maximum output tokens',8192,256,65536],
  ['architectureOutputTokens','Foundation maximum output tokens',4096,256,65536],
  ['temperature','Temperature',0.2,0,2,0.05],
  ['thinking','Enable model thinking',false],
  ['artifactWorkers','Parallel artifact workers',2,1,8],
  ['pmWorkers','Project Management artifact workers',1,1,8],
  ['maxRevisions','Maximum review-driven revision passes',1,0,5],
  ['maxRepairs','Maximum structural repair passes',2,0,5],
  ['reviewEnabled','Run automated draft review',true],
  ['conciseDrafts','Request concise drafts',false],
  ['researchEnabled','Enable public web research',true],
  ['researchQueries','Maximum research queries per artifact',2,0,8],
  ['maxResearchCalls','Public research calls per artifact',40,0,200],
  ['researchCacheTtlDays','Reuse research cache for days',14,0,365],
  ['groomingIncludeEpicContext','Include parent Epic context in story grooming',false],
  ['groomingSourceLimit','Sources per grooming call',1000,1,1000],
  ['groomingExcerptChars','Source excerpt target',64000,200,64000],
  ['groomingSourceBudget','Shared source excerpt budget',1000000,1000,1000000],
  ['blockerBatchSize','Questions per answer batch',15,1,100],
  ['blockerEvidenceCount','Evidence sources per blocker call',12,1,1000],
  ['blockerExcerptChars','Blocker evidence excerpt target',480,200,64000],
 ];
 const profiles={
  Low:{label:'Small, focused work',contextTokens:16384,writerContextTokens:16384,reviewContextTokens:16384,architectureContextTokens:16384,revisionContextTokens:16384,outputTokens:4096,writerOutputTokens:4096,reviewOutputTokens:2048,architectureOutputTokens:4096,artifactWorkers:1,pmWorkers:1,maxRevisions:1,maxRepairs:2,researchQueries:2,maxResearchCalls:8,groomingSourceLimit:1000,groomingExcerptChars:64000,groomingSourceBudget:1000000,blockerBatchSize:5,blockerEvidenceCount:8,blockerExcerptChars:1200},
  Mid:{label:'Everyday project work',contextTokens:32768,writerContextTokens:65536,reviewContextTokens:32768,architectureContextTokens:32768,revisionContextTokens:65536,outputTokens:8192,writerOutputTokens:16384,reviewOutputTokens:4096,architectureOutputTokens:8192,artifactWorkers:2,pmWorkers:1,maxRevisions:2,maxRepairs:3,researchQueries:4,maxResearchCalls:20,groomingSourceLimit:1000,groomingExcerptChars:64000,groomingSourceBudget:1000000,blockerBatchSize:10,blockerEvidenceCount:16,blockerExcerptChars:2400},
  High:{label:'More evidence, deeper work',contextTokens:65536,writerContextTokens:131072,reviewContextTokens:65536,architectureContextTokens:65536,revisionContextTokens:131072,outputTokens:16384,writerOutputTokens:32768,reviewOutputTokens:8192,architectureOutputTokens:16384,artifactWorkers:4,pmWorkers:2,maxRevisions:3,maxRepairs:5,researchQueries:8,maxResearchCalls:40,groomingSourceLimit:1000,groomingExcerptChars:64000,groomingSourceBudget:1000000,blockerBatchSize:15,blockerEvidenceCount:32,blockerExcerptChars:4800},
  Ultra:{label:'Use model and backend capacity',contextTokens:'auto',writerContextTokens:'auto',reviewContextTokens:'auto',architectureContextTokens:'auto',revisionContextTokens:'auto',outputTokens:'auto',writerOutputTokens:'auto',reviewOutputTokens:'auto',architectureOutputTokens:'auto',artifactWorkers:4,pmWorkers:2,maxRevisions:5,maxRepairs:5,researchQueries:8,maxResearchCalls:200,groomingSourceLimit:1000,groomingExcerptChars:64000,groomingSourceBudget:1000000,blockerBatchSize:15,blockerEvidenceCount:'auto',blockerExcerptChars:'auto'},
 };
 function preset(name){const {label,...values}=profiles[name]||{};return values;}
 function expand(system={},project={}){
  const application={...defaults,...preset(system.profile),...system};
  return project.profile?{...application,...preset(project.profile),...project}:{...application,...project};
 }
 const defaults=Object.fromEntries(fields.map(([key,,value])=>[key,value]));
 function normalize(raw={}){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Invalid execution settings.');
  const result={};
  for(const [key,value] of Object.entries(raw)){
   if(key==='profile'){if(!Object.hasOwn(profiles,value))throw Error('Choose Low, Mid, High or Ultra.');result.profile=value;continue;}
   const field=fields.find(f=>f[0]===key);if(!field)throw Error('Unknown execution setting: '+key);
   if(value==='auto'&&(key.endsWith('Tokens')||['groomingSourceLimit','groomingExcerptChars','groomingSourceBudget','blockerEvidenceCount','blockerExcerptChars'].includes(key))){result[key]=value;continue;}
   if(typeof field[2]==='boolean'){
    if(typeof value!=='boolean')throw Error(field[1]+' must be on or off.');
   }else if(typeof value!=='number'||!Number.isFinite(value)||value<field[3]||value>field[4]||(!field[5]&&!Number.isInteger(value)))
    throw Error(field[1]+' must be '+field[3]+'–'+field[4]+'.');
   result[key]=value;
  }
  return result;
 }
 const modelDefaults=Object.freeze({chatModel:'gemma4:12b-16k',embedModel:'nomic-embed-text:latest'});
 // First-pass grooming honors the selected project and system profile.
 function firstPass(system={},project={}){return expand(system,project);}
 const api={fields,defaults,normalize,modelDefaults,profiles,preset,expand,firstPass};
 if(typeof module==='object'&&module.exports)module.exports=api;else root.executionSettings=api;
})(globalThis);

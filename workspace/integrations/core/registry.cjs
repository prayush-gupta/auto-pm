'use strict';
const {existsSync}=require('node:fs');
const path=require('node:path');
const b=require('../tracking-docs/index.cjs');
const cPath=path.join(__dirname,'../design-execution/index.cjs');
const research=require('../../research-providers.cjs').bundle;
const required={
 research:['investigate'],
 tracking:['listWork','getWork','createWork','updateWork','setRelations','listComments','addComment','transitionWork'],
 docs:['listDocuments','getDocument','createDocument','updateDocument'],
 design:['getReference','getSnapshot'],
 executor:['startRun','getRun','getResult']
};
const expected=[...research.adapters.map(a=>a.descriptor.id),
 'tracking.openproject','tracking.jira-cloud','tracking.jira-datacenter','tracking.linear','tracking.github-issues',
 'docs.outline','docs.confluence-cloud','docs.confluence-datacenter','docs.notion',
 'design.penpot','design.figma','design.storybook','executor.opencode','executor.codex','executor.claude-code',
 'executor.github-copilot','executor.antigravity'
];
function registry({designExecution=existsSync(cPath)?require(cPath):null,trackingDocs=b}={}){
 const adapters=new Map();
 for(const bundle of [trackingDocs,designExecution,research].filter(Boolean)){
  if(bundle.contractVersion!==1||!Array.isArray(bundle.adapters))throw Error('Invalid Integration Manager bundle contract version.');
  for(const adapter of bundle.adapters){
   const descriptor=adapter.descriptor;
   if(!expected.includes(descriptor?.id)||descriptor.dimension!==descriptor.id.split('.')[0]||typeof adapter.perform!=='function'||
     !Array.isArray(descriptor.fields)||!Array.isArray(descriptor.operations)||adapters.has(descriptor.id))
    throw Error('Invalid or duplicate Integration Manager adapter.');
   const missing=['probe','validateResource',...required[descriptor.dimension]].filter(name=>!descriptor.operations.includes(name));
   if(missing.length)throw Error(descriptor.id+' is missing operations '+missing.join(', '));
   adapters.set(descriptor.id,adapter);
  }
 }
 return {adapters,descriptors:[...adapters.values()].map(a=>a.descriptor),missing:expected.filter(id=>!adapters.has(id))};
}
module.exports={registry,expected,required};

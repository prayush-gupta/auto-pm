'use strict';
// Storybook 11 docs toolset only. Never expose its test/review/write toolsets.
const {createBundle,verifyBundle,DesignReferenceError}=require('./bundle.cjs');
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,199}$/;
const MAX_TEXT=24*1024; // Runner's entire text reference budget is 32 KiB.
function fail(message){throw new DesignReferenceError('STORYBOOK_UNAVAILABLE',message);}
function text(result){
 if(result?.isError||!Array.isArray(result?.content)||!result.content.length||result.content.some(c=>c.type!=='text'||typeof c.text!=='string'))fail('Storybook documentation is unavailable. Check the catalog and selected component IDs, or import exports.');
 const output=result.content.map(c=>c.text).join('\n\n');
 if(!output.trim()||Buffer.byteLength(output)>MAX_TEXT)fail('Select fewer or smaller Storybook components (24 KiB total).');
 return output;
}
function createStorybookAdapter({projectId,listTools,callTool}){
 async function tool(name,field){
  const listing=await listTools(),found=listing?.tools?.find(t=>t.name===name);
  if(!found||field&&found.inputSchema?.properties?.[field]?.type!=='string')fail('Use the Storybook 11 docs MCP toolset, or import exported documentation.');
  return found;
 }
 return {
  async inspect(){await tool('docs-list');return text(await callTool({name:'docs-list',arguments:{}}));},
  async exportBundle({scope,componentIds,storybookId,notes='',baseBundle}){
   if(!Array.isArray(componentIds)||componentIds.length<1||componentIds.length>8||componentIds.some(id=>typeof id!=='string'||!ID.test(id))||new Set(componentIds).size!==componentIds.length)fail('Select 1–8 distinct component IDs from the Storybook catalog.');
   if(storybookId!==undefined&&(typeof storybookId!=='string'||!ID.test(storybookId)))fail('Select a valid Storybook source ID.');
   const selected=await tool('docs-show','id');
   if(storybookId!==undefined&&selected.inputSchema?.properties?.storybookId?.type!=='string')fail('This catalog does not support selecting a composed Storybook source.');
   const sections=[];
   for(const id of componentIds){
    const response=await callTool({name:'docs-show',arguments:{id,...(storybookId!==undefined?{storybookId}:{})}});
    sections.push('## '+id+'\n\n'+text(response));
    if(Buffer.byteLength(sections.join('\n\n'))>MAX_TEXT)fail('Select fewer or smaller Storybook components (24 KiB total).');
   }
   const files=[];
   if(baseBundle){
    verifyBundle(baseBundle,{projectId});
    // A story-scoped reference cannot be widened into another story/project scope.
    if(baseBundle.manifest.scope.storyIds.length&&(!scope.storyIds.length||scope.storyIds.some(id=>!baseBundle.manifest.scope.storyIds.includes(id))))fail('Select a design basis that covers these stories.');
    for(const file of baseBundle.manifest.files)if(file.path!=='storybook-components.md')files.push({path:file.path,bytes:baseBundle.files.get(file.path)});
    notes=(notes||baseBundle.manifest.notes)+'\nStorybook documentation added to approved basis '+baseBundle.bundleHash+'.';
   }
   const documentation=Buffer.from(sections.join('\n\n'));
   const existingText=files.filter(f=>/\.(md|txt|json)$/i.test(f.path)).reduce((total,f)=>total+f.bytes.length,0);
   if(existingText+documentation.length>32*1024)fail('Combined component documentation and existing notes exceed the worker’s 32 KiB text limit. Select fewer components.');
   return createBundle({projectId,scope,source:{tool:'storybook'},notes,files:[...files,{path:'storybook-components.md',bytes:documentation}],...(baseBundle?.manifest.prototypeCommit?{prototypeCommit:baseBundle.manifest.prototypeCommit}:{})});
  },
 };
}
module.exports={createStorybookAdapter,MAX_TEXT};

'use strict';
const store=require('../design-references/store.cjs');
const {createBundle}=require('../design-references/bundle.cjs');

// The Runner accepts one bundle. Include the specification and immutable
// inventory, then prioritize actual UI exports within its transfer limits.
async function approvePackage(db,p,actor){
 const run=p.content.documentation;
 const revision=run.artifacts['ux/package'].length;
 const inventory=run.uxVisualVersions[revision];
 const spec=run.artifacts['ux/package'][revision-1].body;
 const files=[{path:'approved-ux.md',bytes:Buffer.from(spec)},
  {path:'inventory.json',bytes:Buffer.from(JSON.stringify(inventory))}];
 let remaining=16*1024*1024-files.reduce((n,f)=>n+f.bytes.length,0);
 for(const {bundleHash,path,kind} of inventory){
  if(files.length===16)break;
  const record=p.content.uxDelivery.bundles[bundleHash];
  const bundle=await store.resolve(db,p,null,record,false);
  const bytes=bundle.files.get(path);
  if(!bytes)throw Error('Restore the missing export before approving UX.');
  if(bytes.length>remaining)continue;
  files.push({path,bytes});
  remaining-=bytes.length;
 }
 const created=createBundle({projectId:p.id,scope:{storyIds:[],featureIds:[p.id]},files,
  source:{tool:'penpot'},notes:'Approved UX revision '+revision+'. See approved-ux.md and inventory.json for screen requirements and original references.'});
 const {bundleHash,manifestReference}=await store.retain(db,p,created,actor);
 await store.approve(db,p,bundleHash,actor);
 (run.uxExecutionVersions??={})[revision]={bundleHash,manifestReference};
}
function bindStory(p,id){
 const run=p.content.documentation;
 const revision=run?.approved?.['ux/package'];
 const pin=run?.uxExecutionVersions?.[revision];
 const story=p.content.uxDelivery?.stories?.[String(id)];
 if(!story)return;
 const existing=story.designReference;
 const generated=existing&&Object.values(run?.uxExecutionVersions??{}).some(v=>v.bundleHash===existing.bundleHash);
 if(generated&&(!pin||existing.bundleHash!==pin.bundleHash||run.stale?.['ux/package']))
  throw Error('Review the changed UX package and update the story design before execution.');
 if(!pin||existing||!(['frontend','design','quality'].includes(story.primaryWorkstream)||
   story.prerequisites?.some(d=>d.reference==='ux/package')))return;
 if(run.stale?.['ux/package'])throw Error('Review the changed UX package before execution.');
 story.designReference={...pin};
}
function applicable(run,story){
 const revision=run?.approved?.['ux/package'];
 if(!revision)return [];
 if(run.stale?.['ux/package'])throw Error('Refresh the approved designs before publication.');
 const criteria=new Set((story.acceptance_criteria||[]).map(row=>row?.id).filter(Boolean));
 return (run.uxVisualVersions?.[revision]||[]).filter(file=>
  file.spec?.requirements?.some(id=>criteria.has(id)));
}
function publication(run,story){
 const files=applicable(run,story);
 if(!files.length)return [];
 return ['## Approved UX revision '+run.approved['ux/package'],
  files.map(f=>'- '+f.kind+' · '+f.title+' · '+f.path).join('\n'),
  'Verify the applicable states, controls, navigation, responsive layout and accessibility against these approved views.'];
}
function associate(p,story,id){
 const run=p.content.documentation,files=applicable(run,story);
 if(!files.length)return;
 const revision=run.approved['ux/package'];
 (run.uxStoryVersions??={})[String(id)]={revision,artifacts:files.map(f=>f.bundleHash),
  technical:(story.traces_to||[]).slice(1),requirements:story.acceptance_criteria.map(r=>r.id).filter(Boolean)};
}
module.exports={approvePackage,bindStory,applicable,publication,associate};

'use strict';
const ux=require('./ux.cjs'),ready=require('./readiness.cjs');

// Explicit story and component declarations take priority over classification.
function classify(p,story){
 const components=p.content.bootstrap?.approvedArtifacts?.['stack-manifest']?.content?.components||[];
 const selected=components.filter(c=>story.componentIds?.includes(c.id));
 const declared=[...new Set(selected.map(c=>c.primaryWorkstream).filter(Boolean))];
 if(story.primaryWorkstream)return story.primaryWorkstream;
 if(declared.length===1)return declared[0];
 const rules=[
  ['frontend',/\b(frontend|front end|ui|user interface|web app|mobile app(?:lication)?|mobile client|portal|screen|dashboard|view component)\b/i],
  ['infrastructure',/\b(infrastructure|hosting|deployment|provisioning|networking|container|cluster|terraform)\b/i],
  ['security',/\b(security|authentication|authorization|access control|encryption)\b/i],
  ['data',/\b(database|storage|persistence|data model|migration|warehouse)\b/i],
  ['integration',/\b(integration|connector|webhook|ingestion|adapter|crawler)\b/i],
  ['quality',/\b(test suite|regression tests|quality assurance)\b/i],
  ['design',/\b(prototype|wireframe|design system)\b/i],
  ['backend',/\b(backend|api|service|server|workflow|engine|logic)\b/i]
 ];
 for(const field of [story.title,story.outcome,...selected.map(c=>c.name),...(story.scope||[])]){
  if(typeof field!=='string')continue;
  const hit=rules.find(([,re])=>re.test(field.replace(/[-_]/g,' ')));
  if(hit)return hit[0];
 }
 return 'backend';
}
function prepare(p,story,id){
 const run=p.content.documentation;
 if(run?.stageVersion!==2)return;
 const data=p.content.uxDelivery??={version:1,stories:{}};
 data.stories??={};
 const saved=data.stories[id]||{};
 const primaryWorkstream=saved.primaryWorkstream||classify(p,story);
 const visual=['frontend','design'].includes(primaryWorkstream);
 const prerequisites=structuredClone(saved.prerequisites||story.prerequisites||[]);
 const add=dep=>{if(!prerequisites.some(d=>d.reference===dep.reference))prerequisites.push(dep);};
 for(const dep of ux.designPrerequisites({
  needsUx:visual&&data.ux?.applicability!=='not_applicable'&&run.uxDelivery?.ux?.applicability!=='not_applicable',
  uxRevision:ux.approvedUx(run)?.revision,needsPrototype:visual&&data.prototype?.decision==='required',prototypeReference:'prototype'
 }))add(dep);
 const next=data.stories[id]={...saved,...ready.validateStory({storyId:id,primaryWorkstream,prerequisites})};
 require('./handoff.cjs').bindStory(p,String(id));
 const pin=next.designReference;
 if(pin)add({reference:'bundle:'+pin.bundleHash,revision:pin.bundleHash,gate:'coding',reason:'Use the approved selected design basis.'});
 ready.assert(p,id,'grooming');
 return next;
}
async function preflight(db,p,stories){
 if(p.content.documentation?.stageVersion!==2)return;
 const copy={content:{...p.content,uxDelivery:structuredClone(p.content.uxDelivery)}};
 for(const story of stories){
  const receipt=story.id?(await db.query('SELECT tracker_id FROM pm_proposal.receipts WHERE local_id=$1',[story.id])).rows[0]:null;
  // An isolated placeholder evaluates the gates without creating a tracker item.
  let key=receipt?.tracker_id||1;
  if(!receipt?.tracker_id)while(copy.content.uxDelivery?.stories?.[key])key++;
  prepare(copy,story,key);
  if(!receipt?.tracker_id)delete copy.content.uxDelivery.stories[key];
 }
}
async function bind(db,p,story,id){
 if(p.content.documentation?.stageVersion!==2)return;
 const row=(await db.query('SELECT id,content,version FROM pm_workspace.features WHERE id=$1',[p.id])).rows[0];
 const prior=row.content.uxDelivery?.stories?.[id];
 const metadata=prepare(row,story,id);
 if(!metadata)throw Error('Documentation changed during publication');
 if(require('node:util').isDeepStrictEqual(prior,metadata))return;
 const result=await db.query(`UPDATE pm_workspace.features SET content=jsonb_set(content,'{uxDelivery}',$3::jsonb),
 version=version+1,updated_at=now() WHERE id=$1 AND version=$2`,[row.id,row.version,row.content.uxDelivery]);
 if(result.rowCount!==1)throw Error('Workstream settings changed. Reconcile publication.');
}
module.exports={classify,prepare,preflight,bind};

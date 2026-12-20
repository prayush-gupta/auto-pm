'use strict';
const crypto=require('node:crypto');
const bundle=require('./bundle.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const chunkBytes=512*1024;
async function put(db,project,id,content,actor){
 if(Buffer.byteLength(content)>1048576)throw Error('Artifact exceeds storage limit; reduce screenshot size.');
 const existing=(await db.query('SELECT content FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 AND version=1',[project,id])).rows[0];
 if(existing){if(existing.content!==content)throw Error('Artifact content identity conflict');return;}
 await db.query(`INSERT INTO pm_live.artifacts(project_id,id,version,parent_version,content_hash,content,content_kind,activity_id,author)
 VALUES($1,$2,1,NULL,$3,$4,'markdown','ux-delivery',$5) ON CONFLICT DO NOTHING`,[project,id,hash(Buffer.from(content)),content,actor]);
}
async function screenshotBytes(db,project,shot){
 const ids=shot.objectIds??[shot.objectId],chunks=[];
 for(const id of ids){
  const row=(await db.query('SELECT content FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 AND version=1',[project,id])).rows[0];
  if(!row)return null;
  chunks.push(Buffer.from(row.content,'base64'));
 }
 const bytes=Buffer.concat(chunks);
 if(hash(bytes)!==shot.artifactHash)throw Error('Screenshot integrity failed.');
 return bytes;
}
async function retain(db,p,created,actor){
 bundle.verifyBundle(created,{projectId:p.id});
 const reference='design:'+created.bundleHash;
 const objects={};
 for(const file of created.manifest.files){const bytes=created.files.get(file.path),ids=[];
  for(let offset=0;offset<bytes.length;offset+=chunkBytes){const id='design-blob:'+file.sha256+':'+ids.length;await put(db,p.id,id,bytes.subarray(offset,offset+chunkBytes).toString('base64'),actor);ids.push(id);}
  objects[file.path]=ids;
 }
 await put(db,p.id,reference,bundle.canonicalBytes(created.manifest).toString('utf8'),actor);
 const data=p.content.uxDelivery??={version:1,stories:{}};data.bundles??={};data.stories??={};
 data.bundles[created.bundleHash]??={bundleHash:created.bundleHash,manifestReference:reference,manifest:created.manifest,objects,approved:false};
 for(const id of created.manifest.scope.storyIds){const story=data.stories[id]??={primaryWorkstream:'frontend'};story.prerequisites=[...(story.prerequisites??[]).filter(d=>!d.reference.startsWith('bundle:')),{reference:'bundle:'+created.bundleHash,gate:'coding',revision:created.bundleHash,reason:'Approve the supplied design references before coding.'}];}
 return data.bundles[created.bundleHash];
}
async function approve(db,p,bundleHash,actor){
 const record=p.content.uxDelivery?.bundles?.[bundleHash];if(!record)throw Error('Import a design before approval.');
 await resolve(db,p,null,{bundleHash,manifestReference:record.manifestReference},false);
 await db.query(`INSERT INTO pm_live.artifact_approvals(project_id,id,version,command_id,decision,actor)
 VALUES($1,$2,1,$3,'approved',$4) ON CONFLICT DO NOTHING`,[p.id,record.manifestReference,'design-approval:'+bundleHash,actor]);
 record.approved=true;
 for(const storyId of record.manifest.scope.storyIds){const story=p.content.uxDelivery.stories[storyId]??={};story.designReference={bundleHash,manifestReference:record.manifestReference};}
 return record;
}
async function resolve(db,p,storyId,reference,requireApproval=true){
 const record=p.content.uxDelivery?.bundles?.[reference?.bundleHash];
 if(!record||record.manifestReference!==reference.manifestReference||record.manifest.projectId!==p.id)throw Error('Design reference is not in this project.');
 if(requireApproval){
  if(storyId&&p.content.uxDelivery.stories?.[String(storyId)]?.designReference?.bundleHash!==reference.bundleHash)throw Error('Design reference changed; review the job again.');
  const approved=(await db.query("SELECT 1 FROM pm_live.artifact_approvals WHERE project_id=$1 AND id=$2 AND version=1 AND decision='approved'",[p.id,record.manifestReference])).rows[0];
  if(!approved)throw Error('Approve the design reference before coding.');
 }
 const stored=(await db.query('SELECT content FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 AND version=1',[p.id,record.manifestReference])).rows[0];
 if(!stored||hash(Buffer.from(stored.content))!==reference.bundleHash)throw Error('Design manifest changed or is missing.');
 const files=new Map();
 for(const file of record.manifest.files){const chunks=[];for(const id of record.objects[file.path]??[]){const row=(await db.query('SELECT content FROM pm_live.artifacts WHERE project_id=$1 AND id=$2 AND version=1',[p.id,id])).rows[0];if(!row)throw Error('Design file missing.');chunks.push(Buffer.from(row.content,'base64'));}files.set(file.path,Buffer.concat(chunks));}
 return bundle.verifyBundle({manifest:JSON.parse(stored.content),bundleHash:reference.bundleHash,files},{projectId:p.id,...(storyId?{storyId:String(storyId)}:{})});
}
function imported(p,body){
 if(!Array.isArray(body.files)||body.files.length>16)throw Error('Import up to 16 reference files.');
 return bundle.createBundle({projectId:p.id,scope:{storyIds:body.storyId?[String(body.storyId)]:[],featureIds:[]},notes:body.notes??'',source:{tool:'import'},files:body.files.map(f=>{if(typeof f.base64!=='string'||f.base64.length>6*1024*1024||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(f.base64))throw Error('Invalid reference encoding.');return {path:f.path,mediaType:f.mediaType,bytes:Buffer.from(f.base64,'base64')};})});
}
async function retainEvidence(db,p,response,actor){
 const id=String(response.work_package_id),evidence=structuredClone(response.evidence);
 if(String(response.project_id)!==String(require('../execution.cjs').openProjectId(p))||p.content.uxDelivery?.stories?.[id]?.designReference?.bundleHash!==evidence?.bundleHash)throw Error('Visual evidence does not match the current project and design.');
 if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(evidence.implementationRevision??'')||!Array.isArray(evidence.screenshots)||evidence.screenshots.length>6)throw Error('Invalid visual evidence.');
 const story=p.content.uxDelivery.stories[id];
 const approved=await resolve(db,p,id,story.designReference);
 const candidates=[...approved.files.keys()].filter(path=>path.endsWith('.png'));
 const ui=candidates.filter(path=>/^penpot-0-\d+\.png$/.test(path));
 evidence.workPackage=id;
 for(const shot of evidence.screenshots){
  if(!/^[a-f0-9]{64}$/.test(shot.artifactHash??'')||typeof shot.base64!=='string'||shot.base64.length>6*1024*1024)throw Error('Invalid screenshot.');
  const bytes=Buffer.from(shot.base64,'base64');if(bytes.length>4*1024*1024||hash(bytes)!==shot.artifactHash||!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))throw Error('Screenshot integrity failed.');
  const options=ui.length?ui:candidates;
  const selected=options.find(path=>path===shot.state)||
   (options.length===1&&evidence.screenshots.length===1?options[0]:null);
  if(selected){
   try{shot.comparison={path:selected,...require('../ux-delivery/compare.cjs').compare(approved.files.get(selected),bytes)};}
   catch{shot.comparison={severity:'review',reason:'Unable to decode the selected pair.'};}
  }else shot.comparison={severity:'review',reason:'Select the matching approved screen for this state.'};
  if(shot.comparison.severity!=='none'&&evidence.status==='passed')evidence.status='findings';
  if(bytes.length<=chunkBytes){
   shot.objectId='design-visual:'+shot.artifactHash;
   await put(db,p.id,shot.objectId,bytes.toString('base64'),actor);
   delete shot.base64;
   continue;
  }
  const objectIds=[];
  for(let offset=0;offset<bytes.length;offset+=chunkBytes){
   const objectId='design-visual:'+shot.artifactHash+':'+objectIds.length;
   await put(db,p.id,objectId,bytes.subarray(offset,offset+chunkBytes).toString('base64'),actor);
   objectIds.push(objectId);
  }
  delete shot.base64;
  shot.objectIds=objectIds;
 }
 const history=(p.content.uxDelivery.evidenceHistory??={})[id]??=[];
 history.push(evidence);
 p.content.uxDelivery.evidence=evidence;return evidence;
}
async function retainIntegrationSnapshot(db,p,{connectionId,workId,data},actor){
 const snapshot=structuredClone(data);
 if(snapshot.image?.temporary){
  delete snapshot.image;
  snapshot.coverage.image='temporary-reference';
 }
 const content=JSON.stringify({...snapshot,featureId:p.id,connectionId,workId});
 const evidenceId='design-snapshot:'+hash(Buffer.from(content));
 await put(db,p.id,evidenceId,content,actor);
 if(!workId&&snapshot.fileKey&&snapshot.node&&snapshot.revision){
  const created=bundle.createBundle({projectId:p.id,scope:{storyIds:[],featureIds:[]},
   source:{tool:'import'},notes:'Figma reference · revision '+snapshot.revision,
   files:[{path:'figma-reference.json',bytes:Buffer.from(JSON.stringify(snapshot))}]});
  await retain(db,p,created,actor);
 }
 return {...data,evidenceId};
}
module.exports={retain,approve,resolve,imported,retainEvidence,screenshotBytes,retainIntegrationSnapshot};

'use strict';
async function records(db,project){return (await db.query("SELECT id,result_ref FROM pm_planning.operations WHERE project_id=$1 AND kind='story_split' AND result_ref->>'phase' IN ('applying','complete') ORDER BY created_at,id",[project])).rows.map(r=>({id:r.id,...r.result_ref}));}
async function admission(db,project,storyId){
 for(const row of await records(db,project)){
  if(Number(row.proposal.original.id)===Number(storyId))throw Object.assign(Error('This story is superseded or held for a confirmed split.'),{code:'STORY_SPLIT_FENCED',status:409});
  if(row.phase!=='complete'&&row.affectedIds?.map(Number).includes(Number(storyId)))throw Object.assign(Error('Confirmed story split is incomplete. Resume its verified rewiring before execution.'),{code:'STORY_SPLIT_FENCED',status:409});
 }
}
async function publicationGuard(db,project,storyIds){
 const rows=await records(db,project);
 if(rows.some(r=>storyIds.includes(r.proposal.localId)))throw Object.assign(Error('This publication contains a locally superseded story. Preserve the confirmed substitution; review its current receipts instead of replaying the historical publication.'),{code:'STORY_SPLIT_PUBLICATION_HELD',status:409});
}
function projectGraph(validation,rows){
 let nodes=validation.nodes.map(n=>({...n})),edges=validation.edges.map(e=>({...e}));
 for(const row of rows.filter(r=>r.phase==='complete')){
  const original=nodes.find(n=>n.id===row.proposal.localId);if(!original||nodes.some(n=>row.proposal.stories.some(s=>s.localId===n.id)))continue;
  const replacements=row.proposal.stories.map((s,index)=>({...original,...s,id:s.localId,revision:row.proposal.hash,scope:s.scope,acceptanceCriteria:[],dependencies:[],receipt:{trackerId:row.receipts.replacements[index].id,verified:true},splitOperation:row.id,splitApproved:true,order:original.order+index/1000}));
  const first=replacements[0].id,last=replacements.at(-1).id;
  edges=edges.map(e=>({...e,producer:e.producer===original.id?last:e.producer,consumer:e.consumer===original.id?first:e.consumer}));
  for(let index=1;index<replacements.length;index++)edges.push({producer:replacements[index-1].id,consumer:replacements[index].id,hard:true,type:'integration',evidence:{reference:row.id,revision:row.proposal.hash,reason:'Confirmed sequential story substitution'}});
  nodes=nodes.filter(n=>n.id!==original.id).concat(replacements);
 }
 return {...validation,nodes,edges};
}
module.exports={records,admission,publicationGuard,projectGraph};

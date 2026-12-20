'use strict';
async function handle({pool,projectId,method,action,body}){
 const project=(await pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId])).rows[0];if(!project?.content.outlineCollection?.id)throw Object.assign(Error('Project Outline collection required'),{status:404});
 const collectionId=project.content.outlineCollection.id,outline=require('../planning-outline.cjs').outlineClient({featureId:projectId}),repo=require('./repository.cjs').create(pool,projectId),service=require('./service.cjs').create({repo,outline,collectionId});
 const inventory=async()=>require('../planning-outline.cjs').listCollectionDocuments(outline,collectionId,project.content.outlineCollection.rootId);
 if(method==='GET'&&!action){const docs=await inventory(),pages=await service.pages(docs.map(d=>d.id)),lineage=await repo.list();return {pages,lineage,proposals:await require('./initiative-compilation.cjs').pendingProposals(repo,pages,lineage)};}
 if(action?.startsWith('epic-')){
  const trackerProject=Number(project.content.openProject?.id||project.content.settings?.openProjectId);
  const tracker=require('../planning-v2/publication.cjs').client({featureId:projectId});
  const epics=require('./epic.cjs').create({repo,service,tracker,projectId:trackerProject});
  if(method!=='POST')throw Object.assign(Error('POST required'),{status:405});
  if(action==='epic-observe')return epics.observe(body.epicId);
  if(action==='epic-refresh'){
   const approved=await require('../bootstrap/state.cjs').approved(pool,projectId,'stack-manifest');
   const architecture=approved&&approved.id===project.content.bootstrap?.manifest?.id?{artifactId:approved.id,manifestHash:approved.content_hash,components:approved.content.components,decisions:approved.content.decisions}:null;
   return epics.propose({id:body.epicId,pageIds:body.pageIds||[],decisions:architecture?[{state:'approved',version:architecture.manifestHash,content:architecture}]:[]});
  }
  if(action==='epic-apply')return epics.apply(body.proposalId);
  if(action==='epic-confirm')return epics.confirm(body.epicId,body.lockVersion);
 }
 if(method!=='POST')throw Object.assign(Error('POST required'),{status:405});
 if(action==='edit')return service.edit(body.pageId,body.context,body.documentHash);
 if(action==='apply')return service.apply(body.proposalId);
 if(action==='confirm')return service.confirm(body.pageId,body.documentHash);
 if(action==='queue'){await repo.queue();return {queued:true};}
 if(action==='refresh'){
  if(!['page','selected','changed'].includes(body.mode))throw Error('Choose page, selected or changed refresh');
  const ids=body.mode==='changed'?(await inventory()).map(d=>d.id):body.pageIds;
  if(!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(id=>typeof id!=='string'))throw Error('Select between 1 and 500 authorized pages');
  if(body.mode==='page'&&ids.length!==1)throw Error('Select one page');
  return {proposals:await service.refresh(ids,{changedOnly:body.mode==='changed'})};
 }
 throw Object.assign(Error('Unknown context action'),{status:404});
}
module.exports={handle};

'use strict';
// Runs before global initiative extraction; no Epic or story definitions needed.
const {hash}=require('./page.cjs');
async function compile({pool,project,runId,outline,repo,service,inventory,onProgress=async()=>{},checkAccess=async()=>{}}){
 const collectionId=project.content.outlineCollection?.id;
 if(!collectionId)throw Error('Initiative page synthesis requires the project Outline collection');
 if(!outline&&(!service||!inventory))outline=require('../planning-outline.cjs').outlineClient({featureId:project.id});
 // Bootstrap can execute on an already leased client. Never release that lease.
 const storage=pool?.release?{query:pool.query.bind(pool),connect:async()=>({query:pool.query.bind(pool),release(){}})}:pool;
 repo??=require('./repository.cjs').create(storage,project.id);
 service??=require('./service.cjs').create({repo,outline,collectionId,checkAccess});
 await checkAccess();
 const documents=inventory??await require('../planning-outline.cjs').listCollectionDocuments(outline,collectionId,project.content.outlineCollection.rootId);
 const seen=new Set(),pages=[];
 for(const document of documents){
  if(!document.id||document.collectionId!==collectionId||seen.has(document.id))throw Error('Initiative page inventory crossed its project boundary or contains duplicates');
  seen.add(document.id);
 }
 for(const document of documents){
  await checkAccess();await onProgress({stage:'Synthesizing Outline page contexts',completed:pages.length,total:documents.length,currentPage:document.title||document.id});
  const prior=await repo.head('page:'+document.id),observed=await service.observe(document.id);
  if(observed.accepted&&!observed.stale){pages.push({pageId:document.id,status:'current',version:observed.accepted.id});continue;}
  const proposal=await service.propose(document.id);
  // The automatic step may initialize an empty section. Any previously maintained
  // context, including an intentionally removed section, still requires review.
  if(!prior&&proposal.previousContext===null){
   await checkAccess();const accepted=await service.apply(proposal.proposalId);
   pages.push({pageId:document.id,status:'initialized',version:accepted.id});
  }else{
   await repo.set('initiative-page-proposal:'+document.id,proposal.proposalId);
   pages.push({pageId:document.id,status:'review_required',version:observed.accepted?.id||null,proposalId:proposal.proposalId});
  }
 }
 await checkAccess();
 const counts={total:pages.length,initialized:pages.filter(p=>p.status==='initialized').length,reused:pages.filter(p=>p.status==='current').length,reviewRequired:pages.filter(p=>p.status==='review_required').length};
 const record=await repo.put('initiative-context',runId,{runId,pages,counts,inputHash:hash(pages)},pages.map(p=>p.proposalId||p.version));
 await repo.set('initiative-context:'+runId,record.id);
 await onProgress({stage:'Outline page contexts prepared',completed:pages.length,total:pages.length,pageContextCompilation:{version:record.id,...counts}});
 return {version:record.id,...counts};
}
async function pendingProposals(repo,pages,lineage){
 const proposals=[];
 for(const head of lineage.filter(h=>h.key.startsWith('initiative-page-proposal:'))){
  const p=await repo.get(head.version||head.id),page=pages.find(page=>page.pageId===p?.pageId);
  if(page&&p.kind==='proposal'&&p.documentHash===page.documentHash)proposals.push({proposalId:head.version||head.id,pageId:p.pageId,previousContext:page.context,proposedContext:p.context});
 }
 return proposals;
}
module.exports={compile,pendingProposals};

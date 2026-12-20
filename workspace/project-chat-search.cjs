'use strict';
// The caller must authorize the project chat operation before retrieving evidence.
async function projectEvidence(projectId,query,search=require('./folder-rag-http.cjs').bridge,db){
 require('./intelligence/contracts.cjs').uuid(projectId);
 const {available,scopedHits}=require('./source-context.cjs');
 const retained=db?await available(db,projectId):[];
 const projectIds=[...new Set([projectId,...retained.map(source=>source.owner)])];
 const response=await search('/scoped/search',{query,projectIds});
 const hits=response.results||[];
 return projectIds.flatMap(id=>scopedHits(hits.filter(hit=>hit.projectId===id&&
  (id===projectId||hit.file?.startsWith('uploads/intake/'))),retained.filter(source=>source.owner===id),id))
  .sort((a,b)=>b.score-a.score).slice(0,30);
}
module.exports={projectEvidence};

'use strict';
const {approvedSources}=require('../reconciliation.cjs');
const services=require('../services.cjs');
const uuid=/^[a-f0-9-]{36}$/i;
async function retrieve(db,project,query,adapters=services){
 const sources=approvedSources(project).filter(s=>uuid.test(s.id));
 if(!sources.length)return {projectId:project.id,passages:[],source:'approved-baseline',limitations:['No approved project sources available']};
 // Candidate scope is applied before similarity ranking, never after global retrieval.
 const rows=(await db.query('SELECT doc,body,model,vector FROM pm_workspace.passages WHERE project=$1 AND doc=ANY($2::uuid[])',[project.id,sources.map(s=>s.id)])).rows
  .filter(r=>sources.some(s=>s.id===r.doc&&s.text.includes(r.body)));
 if(!rows.length)return {projectId:project.id,passages:sources.slice(0,6).map(s=>({id:s.id,text:s.text.slice(0,1600)})),source:'authoritative-approved-reference',limitations:['No applicable indexed passages; fetched approved baseline directly']};
 const identity=await adapters.modelIdentity(),compatible=rows.filter(r=>r.model===identity);
 if(!compatible.length)return {projectId:project.id,passages:[],source:'approved-baseline',limitations:['Indexed embeddings use another model; reindex through the existing service']};
 const [vector]=await adapters.embed([query],{expectedIdentity:identity});
 return {projectId:project.id,source:'existing-workspace-retrieval',passages:compatible.map(r=>({id:r.doc,text:r.body,score:adapters.similarity(vector,r.vector)})).sort((a,b)=>b.score-a.score).slice(0,6)};
}
module.exports={retrieve};

'use strict';
// Export selected analytical fields only. Never copy raw integration objects,
// model prompts, credentials, document bodies or artifact contents.
function projectFacts(feature) {
 const facts=[], c=feature.content||{};
 const text=v=>typeof v==='string'||typeof v==='number'?String(v).slice(0,320):null;
 function add(source,record_type,id,label,state,at,quantity=1){
  facts.push({source,record_type,reference:text(id)||String(facts.length+1),label:text(label),state:text(state),
   recorded_at:at&&Number.isFinite(Date.parse(at))?new Date(at).toISOString():null,quantity});
 }
 add('Auto-PM','Feature',feature.id,feature.name,feature.state,feature.updated_at);
 function records(source,type,items){
  for(const [key,item] of Object.entries(items||{})){
   if(!item||typeof item!=='object')continue;
   add(source,type,item.id??key,item.title??item.name??item.subject,item.status??item.state,item.updatedAt??item.createdAt??item.at);
  }
 }
 records('Outline','Page',c.pages);
 records('Outline','Version',c.outlineVersions);
 records('Auto-PM','Feedback',c.feedback);
 records('Auto-PM','Work item',c.items);
 records('Auto-PM','Approval',c.approvals);
 records('Planning','Evidence',c.planningRecords?.evidences);
 records('Planning','Assumption',c.planningRecords?.assumptions);
 records('Research','Search',c.researchJournal?.searches);
 records('Research','Evidence',c.researchJournal?.evidence);
 records('Research','Call',c.researchJournal?.calls);
 records('Design','Story',c.uxDelivery?.stories);
 records('Design','Bundle',c.uxDelivery?.bundles);
 if(c.managedDesign?.fileId)add('Design','File',c.managedDesign.fileId,feature.name);
 if(c.documentation)add('Documentation','Document',c.documentation.id,feature.name,c.documentation.status,c.documentation.updatedAt);
 if(c.finalized)add('Planning','Finalized plan',c.finalized.version,feature.name,'Finalized',c.finalized.at);
 return facts;
}
async function collect(db,feature,{includeAlerts=false}={}){
 const facts=projectFacts(feature);
 // Reporting membership gates the route. Reauthorize normal content access
 // for the activity tables, which enforce content.view through row policies.
 const {storage}=require('../iam/context.cjs');
 const scope=storage.getStore();
 if(!scope?.context||scope.request?.scope?.projectId!==feature.id||scope.request.operation!=='reporting.use')
  throw Object.assign(Error('Feature reporting context required'),{status:403});
 const request={...scope.request,operation:'content.view',readOnly:true};
 const {rows}=await storage.run({...scope,request},()=>db.query(`
  SELECT 'Execution' AS source,'Activity' AS record_type,activity_id::text AS reference,title AS label,status::text AS state,updated_at AS recorded_at,1 AS quantity
  FROM pm_live.activities WHERE project_id=$1
  UNION ALL SELECT 'Execution','Action',id::text,kind,status::text,updated_at,1 FROM pm_live.actions WHERE project_id=$1
  UNION ALL SELECT 'Execution','Artifact',id::text,content_kind,publication_state::text,created_at,1 FROM pm_live.artifacts WHERE project_id=$1
  UNION ALL SELECT 'Outline','Publication',id::text,label,'Published',confirmed_at,1 FROM pm_live.artifact_publications WHERE project_id=$1
 `,[feature.id]));
 if(includeAlerts){
  const alerts=await storage.run({...scope,request},()=>db.query(
   "SELECT id::text AS reference,left(question,240) AS summary FROM pm_live.actions WHERE project_id=$1 AND kind='blocker' AND status='open'",[feature.id]));
  const summaries=new Map(alerts.rows.map(a=>[a.reference,a.summary]));
  for(const row of rows)if(row.record_type==='Action'&&row.state==='open'&&row.label==='blocker')row.alert=summaries.get(row.reference);
 }
 return facts.concat(rows);
}
module.exports={collect,projectFacts};

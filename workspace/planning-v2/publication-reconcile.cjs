'use strict';
// This endpoint resolves uncertainty by positive native evidence. Absence never
// authorises an automatic replacement create or deletion of an external item.
async function verify(db,runId,input,actor,call){
 if(!actor||actor==='local operator'||!String(input.reason||'').trim())throw Error('Signed-in reviewer and reconciliation reason required');
 const publication=require('./publication.cjs'),plan=await publication.preview(db,runId);
 call??=publication.client({featureId:plan.run.project});
 const intent=(await db.query('SELECT * FROM pm_proposal.write_intents WHERE resource_id=$1 FOR UPDATE',[input.resourceId])).rows[0];
 if(intent?.payload?.type==='blocks'){
  const {from,to}=intent.payload;
  if(intent.run_id!==runId||input.resourceId!==require('../bootstrap/publication.cjs').stableId(plan.run.project+':relation:'+from+':'+to))throw Error('Relation is outside this publication plan');
  const receipts=(await db.query("SELECT local_id,tracker_id FROM pm_proposal.receipts WHERE local_id=ANY($1::uuid[]) AND state='confirmed'",[plan.validation.nodes.map(node=>node.id)])).rows;
  const nativeByLocal=new Map(receipts.map(row=>[row.local_id,Number(row.tracker_id)]));
  if(!plan.validation.edges.some(edge=>nativeByLocal.get(edge.producer)===from&&nativeByLocal.get(edge.consumer)===to&&plan.stories.some(story=>story.id===edge.consumer)))throw Error('Relation does not match a current approved prerequisite');
  const matches=require('./prerequisite-relations.cjs').pairs(await publication.collection(call,'/api/v3/work_packages/'+from+'/relations')).filter(edge=>edge.from===from&&edge.to===to);
  if(matches.length!==1)throw Error('Reconciliation requires exactly one positively identified native prerequisite; absence or duplicates remain blocked');
  await db.query("UPDATE pm_proposal.write_intents SET state='resolved',external_id=$2,detail=$3,updated_at=clock_timestamp() WHERE resource_id=$1",[input.resourceId,matches[0].id,{actor,reason:input.reason,positiveEvidence:{relationId:matches[0].id,from,to}}]);
  await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[plan.run.project,actor,'Reconciled publication prerequisite',{resourceId:input.resourceId,relationId:matches[0].id,reason:input.reason}]);
  return {state:'resolved',resourceId:input.resourceId,relationId:matches[0].id};
 }
 const ids=[plan.epic.id,...plan.stories.map(s=>s.id)];
 if(!ids.includes(input.resourceId))throw Error('Resource is outside this approved publication plan');
 if(!intent?.payload)throw Error('No retained write intent; use an approved amendment for external drift');
 const inventory=await publication.collection(call,'/api/v3/projects/'+plan.projectId+'/work_packages?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}])));
 const matches=inventory.filter(r=>(r.description?.raw||'').split(/\r?\n/).includes(publication.marker(input.resourceId)));
 if(matches.length!==1)throw Error('Reconciliation requires exactly one positively identified item; resolve missing or duplicate native records first');
 const native=await call('GET','/api/v3/work_packages/'+matches[0].id),expected=intent.payload;
 const actual=publication.baseline(native),link=k=>Number(expected._links?.[k]?.href?.split('/').pop())||null;
 if(actual.subject!==expected.subject||actual.description!==expected.description.raw||['project','type','parent','status'].some(k=>actual[k]!==link(k)))throw Error('Native item differs from approved content; review an amendment instead of overwriting external edits');
 await db.query("UPDATE pm_proposal.write_intents SET state='resolved',external_id=$2,detail=$3,updated_at=clock_timestamp() WHERE resource_id=$1",[input.resourceId,native.id,{actor,reason:input.reason,positiveEvidence:{trackerId:native.id,lockVersion:native.lockVersion}}]);
 await db.query("UPDATE pm_proposal.receipts SET tracker_id=$2,baseline=$3,state='confirmed',detail=NULL WHERE local_id=$1",[input.resourceId,native.id,actual]);
 await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',[plan.run.project,actor,'Reconciled publication write',{resourceId:input.resourceId,trackerId:native.id,reason:input.reason}]);
 return {state:'resolved',resourceId:input.resourceId,trackerId:native.id};
}
module.exports={verify};

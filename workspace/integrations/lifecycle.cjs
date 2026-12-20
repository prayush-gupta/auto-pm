'use strict';
const {createHash}=require('node:crypto');
const {nativeOperation,boundConnection}=require('./index.cjs');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bounded=(value,size)=>typeof value==='string'&&value.trim()&&value.length<=size;

async function owned(db,featureId,body){
 const {rows:[row]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[featureId]);
 const binding=row?.content?.integrationTracker;
 const [key,item]=Object.entries(binding?.items??{}).find(([,candidate])=>candidate.externalId===body.externalId)??[];
 if(!binding||binding.connectionId!==body.integrationConnectionId||!bounded(body.externalId,240)||
    !item)
  throw Error('Select work published through this Feature’s tracker connection.');
 return {identity:{connectionId:binding.connectionId,externalId:body.externalId},item,key};
}

async function executionStory(db,feature,work,{verifyPublication,pending=false}={}){
 const {identity,item,key}=await owned(db,feature.id,{integrationConnectionId:work.connectionId,externalId:work.externalId});
 const connection=await boundConnection(feature.id,identity.connectionId);
 const call=externalId=>nativeOperation(feature.id,identity.connectionId,'getWork',{externalId});
 const current=await call(identity.externalId);
 const expected=pending?connection.resources.groomingPendingStatus:connection.resources.groomingReadyStatus;
 if(current.state!=='succeeded'||!expected||String(current.data.status)!==expected)
  throw Error('The selected story is outside the configured grooming-ready state.');
 for(const externalId of item.dependencies??[]){
  const prerequisite=await call(externalId);
  if(!connection.resources.prerequisiteDoneStatus||prerequisite.state!=='succeeded'||
     String(prerequisite.data.status)!==connection.resources.prerequisiteDoneStatus)
   throw Error('A published tracker prerequisite is still open.');
 }
 const answers=await decisions(db,feature.id,identity);
 for(const answer of answers){
  if(!verifyPublication)throw Error('Verify the approved blocker publication before execution.');
  await verifyPublication(feature.id,answer);
 }
 const plan=feature.content.documentation;
 const artifact='pm/work-breakdown.json';
 const version=plan?.approved?.[artifact];
 const approved=version&&plan.status==='approved'&&!plan.stale?.[artifact]&&plan.artifacts?.[artifact]?.[version-1]?.data;
 const story=approved?.stories?.find(row=>row.id===key);
 if(!story||!Array.isArray(story.acceptance_criteria)||!story.acceptance_criteria.length||
    !story.title?.trim()||current.data.title!==story.title)
  throw Error('The selected tracker story requires an approved work breakdown and criteria.');
 const {criterionLine}=require('../artifact-contracts.cjs');
 const lines=story.acceptance_criteria.map(value=>'- [ ] '+(typeof value==='string'?value:criterionLine(value)));
 const expectedContent=[story.outcome||story.title,'## Acceptance criteria',lines.join('\n')].join('\n\n');
 const observed=String(current.data.content??'').replace(/\r\n/g,'\n').replace(/\n+auto-pm-operation:[a-f0-9]{64}\s*$/,'').trim();
 if(observed!==expectedContent.trim())throw Error('Review tracker content changed since approved plan publication.');
 const context=JSON.stringify({dependencies:item.dependencies??[],tasks:story.tasks,
  references:story.references,answers:answers.map(a=>({id:a.id,version:a.version,answer:a.content}))});
 const revision=digest([version,current.data.revision]);
 if(String(current.data.revision)!==String(work.revision))throw Error('Review the current tracker revision before Gate 1.');
 return {id:require('./work-identity.cjs').workIdentity(feature.id,identity.connectionId,identity.externalId),
  revision,context,title:story.title,description:story.outcome||story.title,
  acceptance_criteria:story.acceptance_criteria.map((criterion,index)=>typeof criterion==='string'?
   {id:'AC-'+(index+1),text:criterion}:criterion),identity};
}
async function register(db,featureId,body){
 const {identity}=await owned(db,featureId,body);
 if(!bounded(body.question,2000)||!bounded(body.reason,2000)||!bounded(body.requirement,2000))
  throw Error('A question, reason and requirement are required.');
 const current=await nativeOperation(featureId,identity.connectionId,'getWork',{externalId:identity.externalId});
 if(current.state!=='succeeded')return current;
 const scope={integrationWork:identity};
 const key=digest([featureId,identity,body.question,body.reason,body.requirement]);
 const id=key.slice(0,8)+'-'+key.slice(8,12)+'-'+key.slice(12,16)+'-'+key.slice(16,20)+'-'+key.slice(20,32);
 await db.query(`INSERT INTO pm_planning.blocker_questions(id,project_id,scope,question,reason,requirement)
  VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,[id,featureId,scope,body.question,body.reason,body.requirement]);
 return {id,scope};
}
async function decisions(db,featureId,identity){
 const {rows}=await db.query(`SELECT q.id,q.state,q.revision,pub.receipt,a.id AS answer_id,a.version,a.content,pub.document_id
  FROM pm_planning.blocker_questions q
  LEFT JOIN pm_planning.blocker_answers a ON a.question_id=q.id AND a.state='approved' AND a.complete
  LEFT JOIN pm_planning.blocker_publications pub ON pub.answer_id=a.id AND pub.state='published'
  WHERE q.project_id=$1 AND q.scope->'integrationWork'=$2::jsonb AND q.state NOT IN ('dismissed','superseded')
  ORDER BY q.id,a.version`,[featureId,JSON.stringify(identity)]);
 if(new Set(rows.map(row=>row.id)).size!==rows.length||
    rows.some(row=>row.state!=='published'||!row.receipt?.url))throw Error('Publish all current approved blocker answers before resuming.');
 return rows;
}
async function resume(db,featureId,body,{release=false,verifyPublication,pending=false}={}){
 const {identity}=await owned(db,featureId,body);
 if(!bounded(body.expectedRevision,240))throw Error('Refresh the current tracker revision before resuming.');
 const connection=await boundConnection(featureId,identity.connectionId);
 const resources=connection.resources;
 const from=pending?resources.groomingPendingStatus:release?resources.blockerStatus:resources.groomingFailedStatus;
 const to=resources.groomingReadyStatus;
 const transitionId=pending?resources.groomingPendingTransition:release?resources.blockerReleaseTransition:resources.groomingRetryTransition;
 if(!from||!to||from===to)return {state:'unsupported',error:{code:'GROOMING_STATUS_MAPPING',message:'Configure distinct native source and ready statuses on the tracker connection.'}};
 const current=await nativeOperation(featureId,identity.connectionId,'getWork',{externalId:identity.externalId});
 if(current.state!=='succeeded')return current;
 const approved=await decisions(db,featureId,identity);
 if(release&&(!approved.length||!verifyPublication))throw Error('Approved and published decisions are required for blocker release.');
 const signature=digest(approved);
 const authorizePublish=async()=>{
  const {item}=await owned(db,featureId,body);
  const fresh=await decisions(db,featureId,identity);
  if(digest(fresh)!==signature)return false;
  for(const externalId of item.dependencies??[]){
   if(!resources.prerequisiteDoneStatus)return false;
   const prerequisite=await nativeOperation(featureId,identity.connectionId,'getWork',{externalId});
   if(prerequisite.state!=='succeeded'||String(prerequisite.data.status)!==resources.prerequisiteDoneStatus)return false;
  }
  if(release||pending)for(const answer of fresh){
   if(!verifyPublication)return false;
   await verifyPublication(featureId,answer);
  }
  return true;
 };
 const key=digest([identity,body.expectedRevision,signature,from,to]);
 const externalId=identity.externalId;
 const observed=String(current.data.status);
 if(observed!==from&&observed!==to)throw Error('The work is outside the configured grooming transition.');
 const transition=await nativeOperation(featureId,identity.connectionId,'transitionWork',{
  externalId,expectedRevision:body.expectedRevision,status:to,transitionId,expectedStatus:from
 },{authorizePublish,requestKey:'grooming-transition:'+key});
 if(transition.state!=='succeeded')return transition;
 if(release){
  const content='Approved blocker decisions:\n'+approved.map(answer=>answer.receipt.url).join('\n');
  const comment=await nativeOperation(featureId,identity.connectionId,'addComment',{externalId,content},
   {authorizePublish,requestKey:'grooming-comment:'+key});
  if(comment.state!=='succeeded')return comment;
 }
 return transition;
}
function assignments(feature){
 const tracker=feature.content.integrationTracker,plan=feature.content.documentation;
 const artifact='pm/work-breakdown.json',version=plan?.approved?.[artifact];
 if(!version||plan.status!=='approved'||plan.stale?.[artifact])return [];
 const stories=plan.artifacts?.[artifact]?.[version-1]?.data?.stories??[];
 return stories.flatMap(story=>{
  const externalId=tracker.items?.[story.id]?.externalId;
  if(!externalId)return [];
  const id=require('./work-identity.cjs').workIdentity(feature.id,tracker.connectionId,externalId);
  if(Object.values(feature.content.jobs??{}).some(i=>i.integration&&!i.integration.successor&&!require('./qa-assessment.cjs').repairable(i)&&i.state!=='cancelled'&&i.job?.work_package?.id===id))return [];
  return [{id,title:story.title,externalId}];
 });
}
async function preview(db,feature,externalId,options){
 const connectionId=feature.content.integrationTracker.connectionId;
 if(!assignments(feature).some(a=>a.externalId===externalId))throw Error('Select an approved published assignment.');
 const result=await nativeOperation(feature.id,connectionId,'getWork',{externalId});
 if(result.state!=='succeeded')throw Error('The current tracker revision is unavailable.');
 const work={connectionId,externalId,revision:result.data.revision};
 const selected=await executionStory(db,feature,work,options);
 return {work,selected,contextHash:digest(selected)};
}
module.exports={register,resume,executionStory,assignments,preview};

'use strict';
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
async function retry({tracker,projectId,storyId,expectedVersion,failureReference,owned,checkAccess=async()=>{}}){
 if(!Number.isSafeInteger(storyId)||storyId<1||!Number.isSafeInteger(expectedVersion)||expectedVersion<0)fail(400,'Current story identity and revision required.');
 if(!owned)fail(403,'This story is not linked to the selected project.');
 await checkAccess();
 const path='/api/v3/work_packages/'+storyId,story=await tracker('GET',path);
 if(story.id!==storyId||Number(story._links?.project?.href?.split('/').pop())!==projectId||!['user story','task'].includes(story._links?.type?.title?.toLowerCase()))fail(403,'Story project or type changed.');
 if(story.lockVersion!==expectedVersion)fail(409,'The story changed. Refresh its status before retrying.');
 if(!['Failed','Needs Clarification'].includes(story._links?.status?.title))fail(409,'Only a story in Failed or Needs Clarification can be retried. Refresh its current status.');
 // Failed is sufficient authority to retry. Historical comments may be absent
 // or unreadable and must not prevent a fresh grooming attempt.
 let failure=null;
 if(story._links.status.title!=='Failed'){
  const activities=await require('./grooming-dependencies.cjs').collection(tracker,path+'/activities');
  failure=require('./grooming-failure.cjs').latest(activities);
  if(!failure||failure.reference!==failureReference)fail(409,'The grooming failure changed. Refresh before retrying.');
 }
 // A fresh tracker revision gives the existing scanner a new durable run identity.
 // Resume the recorded pass; a saved heading is not proof that answers are complete.
 const savedDraft=require('./regrooming.cjs').hasDraft(story);
 const target=savedDraft?'Clarified':'Idea';
 const statuses=await require('./grooming-dependencies.cjs').collection(tracker,'/api/v3/statuses'),matches=statuses.filter(s=>s.name===target);
 if(matches.length!==1)fail(409,'The grooming retry destination is unavailable or ambiguous.');
 await checkAccess();
 await tracker('PATCH',path,{lockVersion:expectedVersion,_links:{status:{href:'/api/v3/statuses/'+matches[0].id}}});
 const after=await tracker('GET',path);
 const status=after._links?.status?.title;
 if(after.lockVersion<=expectedVersion||!['Idea','Clarified','Grooming','Groomed','Needs Clarification','Failed'].includes(status))fail(409,'The retry status could not be confirmed. Refresh the story before trying again.');
 return {story_id:storyId,status,lock_version:after.lockVersion,queued:true,...(failureReference?{retry_from_failure:failureReference}:{})};
}
module.exports={retry};

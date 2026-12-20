'use strict';
// A failed run reports its outcome on the authoritative tracker story.
async function report({tracker,projectId,storyId,expectedVersion,resultId,reason,failureStatus}){
 const read=()=>tracker('GET','/api/v3/work_packages/'+storyId);
 const identity=story=>{if(story.id!==storyId||Number(story._links?.project?.href?.split('/').pop())!==projectId||!['user story','task'].includes(story._links?.type?.title?.toLowerCase()))throw Error('Grooming failure story identity changed');};
 const catalogue=await require('./grooming-dependencies.cjs').collection(tracker,'/api/v3/statuses');
 const destination=failureStatus|| (catalogue.some(s=>s.name==='Failed')?'Failed':'Needs Clarification');
 if(!['Failed','Needs Clarification'].includes(destination))throw Error('Invalid grooming failure destination');
 let story=await read();identity(story);const retryMode=require('./grooming-mode.cjs').reconciliationEnabled(story.description?.raw)?'reconcile':'initial';expectedVersion=require('./grooming-review.cjs').failureVersion(story,expectedVersion);
 if(story._links.status.title!==destination){
  if(!['Idea','Clarified','Grooming'].includes(story._links.status.title)||story.lockVersion!==expectedVersion)return {story_id:storyId,status:story._links.status.title,lock_version:story.lockVersion,tracker_authoritative:true,skipped:'Story changed after this grooming attempt'};
  const statuses=await require('./grooming-dependencies.cjs').collection(tracker,'/api/v3/statuses'),matches=statuses.filter(s=>s.name===destination);
  if(matches.length!==1)throw Error('Missing or ambiguous '+destination+' status');
  try{await tracker('PATCH','/api/v3/work_packages/'+storyId,{lockVersion:story.lockVersion,_links:{status:{href:'/api/v3/statuses/'+matches[0].id}}});}catch(error){const current=await read();if(current._links?.status?.title!==destination)throw error;}
  story=await read();identity(story);if(story._links.status.title!==destination)throw Error('Grooming failure transition was not confirmed');
 }
 const marker='Grooming failure reference: '+resultId;
 const activities=await require('./grooming-dependencies.cjs').collection(tracker,'/api/v3/work_packages/'+storyId+'/activities');
 if(!activities.some(a=>(a.comment?.raw||'').split(/\r?\n/).includes(marker))){
  // Re-read immediately before the comment so a user move is never undone.
  const current=await read();identity(current);
  if(current._links.status.title!==destination)return {story_id:storyId,status:current._links.status.title,tracker_authoritative:true};
  await tracker('POST','/api/v3/work_packages/'+storyId+'/activities',{comment:{raw:'Grooming could not complete.\n\n'+reason+'\n\nGrooming retry mode: '+retryMode+'\n\nUpdate this story in OpenProject and move it to Idea or Clarified when it is ready for another grooming pass.\n\n'+marker}});
 }
 return {story_id:storyId,status:story._links.status.title,lock_version:story.lockVersion,tracker_authoritative:true};
}
function latest(activities){
 const records=activities.filter(a=>(a.comment?.raw||'').startsWith('Grooming could not complete.')).sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||''))||Number(a.id||0)-Number(b.id||0));
 const record=records.at(-1);if(!record)return null;
 const raw=record.comment.raw,reference=raw.match(/Grooming failure reference: ([^\r\n]+)/)?.[1]||null;
 let reason=raw.replace(/^Grooming could not complete\.\s*/, '').split('\n\nUpdate this story in OpenProject')[0].split('\n\nGrooming failure reference:')[0].trim();
 for(let i=0;i<4;i++){try{const parsed=JSON.parse(reason.replace(/^\d{3} - /,''));if(typeof parsed==='string')reason=parsed;else if(typeof parsed?.error==='string')reason=parsed.error;else break;}catch{break;}}
 const retry_mode=raw.match(/Grooming retry mode: (initial|reconcile)/)?.[1]||'initial';
 reason=reason.split('\n\nGrooming retry mode:')[0];
 const capacity=/context|prompt.*budget|scoped grooming budget/i.test(reason);
 return {reason,reference,retry_mode,at:record.createdAt||null,category:capacity?'capacity':'execution',next:capacity?'The grooming input exceeded a processing limit. Resolve the model capacity or evidence issue, then use Resume Story to try grooming again.':'Review the recorded grooming error and correct its cause, then use Resume Story to continue.'};
}
module.exports={report,latest};

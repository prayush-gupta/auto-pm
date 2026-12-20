'use strict';
const {retry}=require('./grooming-retry.cjs');
async function ownsTask({tracker,trackerProjectId,storyId,workspaceProjectId,resolveProject}){
 if(!Number.isSafeInteger(storyId)||storyId<1)return false;
 const task=await tracker('GET','/api/v3/work_packages/'+storyId);
 return task._links?.type?.title?.toLowerCase()==='task'&&Number(task._links?.project?.href?.split('/').pop())===trackerProjectId&&await resolveProject(trackerProjectId,storyId)===workspaceProjectId;
}
// Apply recorded decisions before creating the next scanner revision. The
// pre-application version fences the user's click; application may advance it.
async function resume(input,{evaluate}){
 const {tracker,projectId,storyId,expectedVersion,owned,checkAccess=async()=>{}}=input;
 if(!owned)throw Object.assign(Error('This story or task is not linked to the selected project.'),{status:403});
 await checkAccess();
 const path='/api/v3/work_packages/'+storyId,story=await tracker('GET',path);
 if(story.id!==storyId||Number(story._links?.project?.href?.split('/').pop())!==projectId||!['user story','task'].includes(story._links?.type?.title?.toLowerCase()))throw Object.assign(Error('Story or task project or type changed.'),{status:403});
 if(story.lockVersion!==expectedVersion)throw Object.assign(Error('The story or task changed. Refresh its status before resuming.'),{status:409});
 if(story._links.status.title!=='Failed')return retry(input);
 await evaluate(storyId);
 const after=await tracker('GET',path);
 if(after._links?.status?.title!=='Failed')return {story_id:storyId,status:after._links?.status?.title,lock_version:after.lockVersion};
 return retry({...input,expectedVersion:after.lockVersion});
}
module.exports={resume,ownsTask};

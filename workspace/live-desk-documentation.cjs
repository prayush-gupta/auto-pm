// Documentation decisions use the existing project routes and their revision checks.
function view(project){
 const run=project.content?.documentation;
 if(project.state!=='documentation'||!run)return null;
 return {version:project.version,runId:run.id,status:run.status,gate:'G'+(run.stage+1),
  questions:Object.entries(require('./documentation.cjs').pendingOwnerQuestions(run)).map(([key,questions])=>({key,questions})),
  artifacts:run.status==='in_review'?(run.manifest||[]).map(key=>({key,version:run.artifacts?.[key]?.at(-1)?.version,
   content:run.artifacts?.[key]?.at(-1)?.body||''})):[],
  findings:run.stage===3?(run.validation||[]).map(issue=>issue.text):[]};
}
module.exports={view};

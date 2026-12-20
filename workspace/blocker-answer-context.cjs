// Clarification answers use requirements and approved decisions, never the
// project document inventory. Provenance and concurrency fences stay server-side.
function clean(value=''){
 return require('./grooming-sanitize.cjs').text(String(value))
  .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi,'')
  .replace(/\[(?:S\d+)(?:[,\s]+S?\d+)*\]/g,'').trim();
}
function requirements(value=''){
 const text=String(value).replace(/<!-- auto-pm:(collected|review|evidence|blockers):start -->[\s\S]*?<!-- auto-pm:\1:end -->/g,'');
 const lines=[];let skip=0;
 for(const line of text.split('\n')){
  const heading=line.match(/^(#{1,6})\s+(.+)$/);
  if(heading){
   if(skip&&heading[1].length<=skip)skip=0;
   if(/^(?:Consolidated grooming evidence|Collected story evidence|Grooming source review|Sources?|Source documentation|Source references|Recorded clarification answers|Open questions|Evidence)(?:\b|$)/i.test(heading[2]))skip=heading[1].length;
  }
  if(!skip&&!/^\s*(?:Reference|Receipt|Auto-PM-ID|Source documentation)\s*:/i.test(line))lines.push(line);
 }
 const seen=new Set();
 return clean(lines.join('\n')).split('\n').filter(line=>{if(seen.has(line))return false;seen.add(line);return true;}).join('\n');
}
async function load(db,project,selected){
 const {rows}=await db.query(`SELECT q.id,q.scope,q.question,q.reason,q.requirement,q.revision,q.state,
  coalesce((SELECT jsonb_agg(l.story_id ORDER BY l.story_id) FROM pm_planning.blocker_story_links l WHERE l.question_id=q.id AND l.project_id=q.project_id),'[]') AS story_ids,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'version',a.version,'content',a.content) ORDER BY a.version)
    FROM pm_planning.blocker_answers a WHERE a.question_id=q.id AND a.state='approved' AND a.complete
    AND EXISTS(SELECT 1 FROM pm_planning.blocker_publications bp WHERE bp.answer_id=a.id AND bp.state='published')),'[]') AS answers
  FROM pm_planning.blocker_questions q WHERE q.project_id=$1
    AND q.scope IN (SELECT value FROM jsonb_array_elements($2::jsonb)) ORDER BY q.id`,
 [project.id,JSON.stringify(selected.map(q=>q.scope))]);
 return {questions:rows};
}
function answerContext({questions,context,stories}){
 return {
  questions:questions.map((q,index)=>({id:'Q'+(index+1),question:clean(q.question),requirement:clean(q.requirement)})),
  approved_decisions:(context.confirmed_decisions||[]).filter(q=>q.state==='published').flatMap(q=>(q.answers||[]).map(a=>({question:clean(q.question),decision:clean(a.content?.response),assumptions:(a.content?.assumptions||[]).map(clean),limitations:(a.content?.uncertainties||[]).map(clean)}))),
  stories:stories.map(s=>({id:s.id,title:clean(s.subject),requirements:requirements(s.description)})),
 };
}
function fit(input,maxTokens,capacity){
 if(require('./profile-capacity.cjs').estimate({prompt:JSON.stringify(input)},capacity)>maxTokens)
  throw Object.assign(Error('The selected questions, story requirements and approved decisions exceed the model context. Select fewer questions or use a larger-context model; required content was preserved.'),{code:'PROFILE_INPUT_TOO_LARGE'});
 return input;
}
module.exports={answerContext,fit,load,requirements};

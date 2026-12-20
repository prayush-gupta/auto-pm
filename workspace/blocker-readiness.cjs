const {AsyncLocalStorage}=require('node:async_hooks');
const context=new AsyncLocalStorage();
async function locked(pool,key,fn){
 const active=context.getStore();if(active?.key===key)return fn(active.db);
 const db=await pool.connect();let acquired=false;
 try{
  await db.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[key]);acquired=true;
  return await context.run({documents:new Map(),key,db},()=>fn(db));
 }finally{try{if(acquired)await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[key]);}finally{db.release();}}
}
const story=(pool,project,id,fn)=>locked(pool,'blocker-story:'+project+':'+id,fn);
// One owned decision document per project. Use its logical identity so initial
// document provisioning and subsequent publications share the same lock.
const document=(pool,project,fn)=>locked(pool,'blocker-document:'+project+':decisions',fn);
async function readDocument(id,read){
 const documents=context.getStore()?.documents;if(!documents)return read();
 if(!documents.has(id))documents.set(id,Promise.resolve().then(read));
 try{return await documents.get(id);}catch(error){documents.delete(id);throw error;}
}
function refresh(){context.getStore()?.documents.clear();}
async function fence(db,project,id){
 // Compatible shared authority locks allow independent stories to finish
 // together while preventing concurrent destination/authority changes.
 await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR SHARE',[project]);
 await db.query('SELECT project_id FROM pm_planning.project_modes WHERE project_id=$1 FOR SHARE',[project]);
 await db.query('SELECT story_id FROM pm_planning.blocker_story_state WHERE project_id=$1 AND story_id=$2 FOR UPDATE',[project,id]);
 await db.query('SELECT question_id FROM pm_planning.blocker_story_links WHERE project_id=$1 AND story_id=$2 FOR SHARE',[project,id]);
 await db.query('SELECT q.id FROM pm_planning.blocker_questions q JOIN pm_planning.blocker_story_links l ON l.question_id=q.id WHERE l.project_id=$1 AND l.story_id=$2 ORDER BY q.id FOR SHARE OF q',[project,id]);
 await db.query('SELECT a.id FROM pm_planning.blocker_answers a JOIN pm_planning.blocker_story_links l ON l.answer_id=a.id WHERE l.project_id=$1 AND l.story_id=$2 ORDER BY a.id FOR SHARE OF a',[project,id]);
 await db.query('SELECT bp.answer_id FROM pm_planning.blocker_publications bp JOIN pm_planning.blocker_story_links l ON l.answer_id=bp.answer_id WHERE l.project_id=$1 AND l.story_id=$2 ORDER BY bp.answer_id FOR SHARE OF bp',[project,id]);
 refresh();
}
function fingerprint(story,links,requirementsHash){
 return require('./planning-modes.cjs').hash({requirements:requirementsHash(story),decisions:links.map(l=>({question:l.question_id,state:l.state,question_state:l.question_state,scope:l.scope,answer:l.answer_id,version:l.version,answer_state:l.answer_state,complete:l.complete,publication_state:l.publication_state,content:l.answer_content,resolved_question:l.resolved_question_id,resolved_state:l.resolved_question_state,resolved_scope:l.resolved_scope,evidence:l.evidence,dismissal:l.dismissal_reason})).sort((a,b)=>String(a.question).localeCompare(String(b.question)))});
}
module.exports={story,document,readDocument,refresh,fence,fingerprint};

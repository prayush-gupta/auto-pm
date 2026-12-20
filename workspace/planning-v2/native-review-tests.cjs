const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Pool}=require('pg');
const engine=require('./engine.cjs'),{review}=require('./story-review.cjs'),{hash}=require('../planning-modes.cjs');
const pool=new Pool({host:process.env.PGHOST||'postgres',database:process.env.PGDATABASE||'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD});
(async()=>{
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const project=randomUUID(),id=randomUUID(),first=randomUUID(),second=randomUUID();
  const content={planningAcceptanceTest:true,approved:[{id:'source',title:'Requirements',text:'Users submit requests and receive a confirmation.'}]};
  await db.query('INSERT INTO pm_workspace.features(id,name,content) VALUES($1,$2,$3)',[project,'Native story review rollback fixture',content]);
  const sources=engine.sourceSnapshot({content}),snapshot={sources,sourceHash:hash(sources),sections:engine.sections(sources,1000)};
  const story=(id,title)=>({id,title,outcome:'A user observes a confirmed request.',parentId:randomUUID(),references:[{sectionId:snapshot.sections[0].sectionId}],dependencies:[],uncertainty:[]});
  const output={stories:[story(first,'Submit request'),story(second,'View confirmation')],uncertainty:[{issue:'Assume requests require sign-in',affectedItems:[],references:[],approvalRequired:true}]};
  let revision=hash(output);
  await db.query("INSERT INTO pm_proposal.runs(id,project,stage,snapshot,state,output,revision) VALUES($1,$2,'stories',$3,'complete',$4,$5)",[id,project,snapshot,output,revision]);
  const send=input=>review(db,id,{revision,action:'approve',storyIds:[first],...input},'fixture-reviewer');
  await assert.rejects(send({revision:'old'}),/STALE/);
  await assert.rejects(send({storyIds:[randomUUID()],acceptUncertainty:true}),/Unknown/);
  await assert.rejects(send({storyIds:[first,first],acceptUncertainty:true}),/unique/);
  await assert.rejects(send({}),/Explicit assumption/);
  let r=await send({acceptUncertainty:true});assert.equal(r.approval.revision,null);assert.deepEqual(Object.keys(r.approval.items),[first]);
  const again=await send({acceptUncertainty:true});assert.deepEqual(again.approval,r.approval);
  r=await send({storyIds:[second],acceptUncertainty:true});assert.equal(r.approval.revision,revision);
  r=await send({action:'edit',storyId:first,title:'Submit a request',outcome:'The submitted request is saved.'});assert.equal(r.approval,null);assert.notEqual(r.revision,revision);assert.deepEqual(r.output.stories[0].references,output.stories[0].references);assert.equal(r.output.stories[1].id,second);
  await assert.rejects(send({action:'edit',storyId:first,title:'Outdated edit',outcome:'Old'}),/STALE/);
  revision=r.revision;
  await assert.rejects(send({action:'edit',storyId:first,title:'',outcome:'Test'}),/string/);
  await db.query("UPDATE pm_workspace.features SET content=jsonb_set(content,'{approved,0,text}',to_jsonb('Changed approved source'::text)) WHERE id=$1",[project]);
  await assert.rejects(send({acceptUncertainty:true}),/STALE/);
  console.log('PASS partial approval, assumption consent, idempotency, full approval, edit invalidation, source preservation, stale revision/source guards');
 }finally{await db.query('ROLLBACK');db.release();}
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());

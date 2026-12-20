'use strict';
// Individual planning-step integration checks. Disposable rows roll back; no
// model, Outline, tracker, Runner or test-project execution is performed.
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const engine=require('./engine.cjs'),{hash}=require('../planning-modes.cjs'),review=require('./plan-review.cjs');
const pool=new Pool({host:process.env.PGHOST||'postgres',database:process.env.PGDATABASE||'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD});
(async()=>{const db=await pool.connect();try{
 await db.query('BEGIN');
 const project=randomUUID(),root=randomUUID(),id=randomUUID(),sources=[{id:'source',title:'Calculator',text:'Add two numbers and show previous calculations.'}];
 const content={planningAcceptanceTest:true,approved:sources,settings:{openProjectId:17}};
 await db.query('INSERT INTO pm_workspace.features(id,name,content) VALUES($1,$2,$3)',[project,'Work-first step fixture',content]);
 const pinned=engine.sourceSnapshot({content}),sections=engine.sections(pinned,1000),reference={sectionId:sections[0].sectionId};
 const initiatives=[{id:randomUUID(),title:'Addition',purpose:'Show sum',scope:[],exclusions:[],references:[reference],storyGuidance:'Observable outcomes; detailed planning follows in grooming',uncertainty:[]},{id:randomUUID(),title:'Sum inputs',purpose:'Show sum',scope:[],exclusions:[],references:[reference],storyGuidance:'Observable outcomes; detailed planning follows in grooming',uncertainty:[]}];
 const output={epics:initiatives,uncertainty:[]},revision=hash(output),prompts={};for(const key of ['epics','stories','merge','consolidate',...require('./work-first-contracts.cjs').keys])prompts[key]=await require('./prompts.cjs').get(db,key);
 const snapshot={pipeline:'work-first-v1',sources:pinned,sourceHash:hash(pinned),sections,config:engine.configuration(),model:'fixture',prompts,foundationItems:[{id:'FND-build',title:'Build',outcome:'Clean checkout builds',requirementIds:['FND-1'],dependsOn:[]}]};
 await db.query("INSERT INTO pm_proposal.runs(id,project,stage,snapshot,state,output,revision,approval) VALUES($1,$2,'epics',$3,'complete',$4,$5,$6)",[root,project,snapshot,output,revision,{revision}]);
 await db.query("INSERT INTO pm_proposal.runs(id,project,parent,stage,snapshot) VALUES($1,$2,$3,'consolidation',$4)",[id,project,root,{...snapshot,parentRevision:revision,originalEpics:initiatives}]);
 let badDedup=0;const calls=[];
 const infer=async(key,input)=>{
  calls.push(key);
  if(key==='workDedup'){
   if(!badDedup++){return {groups:[{memberIds:[input.work[0].id,'unknown-id'],reason:'Invalid identity'}]};}
   const groups=new Map();for(const w of input.work){const g=groups.get(w.outcome)||{memberIds:[],title:w.title,outcome:w.outcome};g.memberIds.push(w.id);groups.set(w.outcome,g);}return {groups:[...groups.values()].filter(g=>g.memberIds.length>1).map(g=>({memberIds:g.memberIds,reason:'Same observable outcome'}))};
  }
  if(key==='masterStories')return {stories:input.work.map(w=>({workIds:[w.id],title:w.title,outcome:w.outcome,groomingQuestions:['Confirm visual styling in grooming']}))};
  if(key==='storyDependencies')return {links:[]};
  if(key==='storyCategories')return {groups:[{topicId:'new',title:'Calculator',purpose:'Calculate results',storyIds:input.stories.map(s=>s.id)}]};
  throw Error('Unexpected legacy planning stage '+key);
 };
 const plan=await engine.execute(db,id,infer);
 assert.equal(plan.state,'complete');assert.equal(plan.output.masterStories.length,2);assert.equal(plan.output.epics[0].title,'Foundation');assert.equal(plan.approval,null);assert.equal(plan.output.coverage.initiatives.length,2);assert.deepEqual(plan.output.coverage.foundationItems,['FND-build']);assert(badDedup>=2);assert(calls.indexOf('masterStories')>calls.indexOf('workDedup'));assert(calls.indexOf('storyCategories')>calls.indexOf('storyDependencies'));
 console.log('PASS: planning step retries invalid partitions and saves unapproved deduplicated master stories, dependencies and Foundation-first categories.');
 // Cache reuse is tested by re-running the SAME step after a simulated interruption.
 await db.query("UPDATE pm_proposal.runs SET state='failed' WHERE id=$1",[id]);
 const replay=await engine.execute(db,id,async()=>{throw Error('Saved checkpoint was not reused');});assert.deepEqual(replay.output,plan.output);
 console.log('PASS: planning step resumes every validated model checkpoint without new inference.');
 await assert.rejects(engine.approve(db,id,'old-revision','fixture'),/STALE/);
 assert.equal((await engine.run(db,id)).approval,null);
 const approved=await engine.approve(db,id,plan.revision,'fixture',false);
 assert.equal(approved.approval.scope,'whole-plan');assert.equal(approved.approval.questionsDeferredToGrooming,true);
 const projected=(await db.query("SELECT * FROM pm_proposal.runs WHERE parent=$1 AND stage='stories' ORDER BY id",[id])).rows;
 assert.equal(projected.length,2);assert(projected.every(p=>p.approval.revision===p.revision));
 const validated=await require('./verified-plan.cjs').load(db,id);assert(validated.plans.every(p=>require('./verified-plan.cjs').approved(p,validated.validation)));
 assert.equal(validated.validation.nodes.length,2);assert.equal(validated.validation.edges.length,1);assert.equal(validated.validation.groomingQuestions.length,1);
 await engine.approve(db,id,plan.revision,'fixture',false);assert.equal((await db.query("SELECT count(*)::int AS count FROM pm_proposal.runs WHERE parent=$1 AND stage='stories'",[id])).rows[0].count,2);
 const current=await require('./current-review.cjs').load(db,{id:project,content});assert(current.planningReview.plans.every(p=>p.approvalCurrent));
 console.log('PASS: one revision-bound plan approval creates approved reporting projections, retains draft dependencies and defers questions to grooming; repeat approval is idempotent.');
 await assert.rejects(require('./story-review.cjs').review(db,projected[0].id,{action:'approve'},'fixture'),/complete master plan/);
 review.validate(approved.output);
 await assert.rejects(review.requestChanges(db,id,{revision:plan.revision,reason:''},'fixture'),/Describe/);
 await assert.rejects(review.requestChanges(db,id,{revision:'stale',reason:'Separate the reporting topics'},'fixture'),/STALE/);
 await review.requestChanges(db,id,{revision:plan.revision,reason:'Separate reporting topics without rewriting stories'},'fixture');
 const queued=await engine.run(db,id);assert.equal(queued.state,'queued');assert.equal(queued.approval,null);assert.equal(queued.snapshot.reviewFeedback.reason,'Separate reporting topics without rewriting stories');
 console.log('PASS: whole-plan change requests reject blank/stale feedback and queue an unapproved revision.');
 const originalFetch=global.fetch;global.fetch=async()=>({json:async()=>({models:[]})});
 try{
  const foundationArtifact={id:randomUUID(),content:{foundation:snapshot.foundationItems,features:[]}},manifest={id:randomUUID(),content_hash:'fixture-manifest'};
  const raw=await engine.startBootstrap(db,project,foundationArtifact,manifest,async(key,input)=>{assert.equal(key,'epics');return {epics:initiatives.map(({id,...initiative})=>initiative),uncertainty:[]};});
  assert.equal(raw.output.epics.length,2,'source initiatives must not be grouped before story planning');
  assert.equal(raw.snapshot.foundationItems[0].id,'FND-build');assert.equal(raw.snapshot.manifestId,manifest.id);assert.equal(raw.state,'complete');
  const same=await engine.startBootstrap(db,project,foundationArtifact,manifest,async()=>{throw Error('Completed source inventory must not replay');});assert.equal(same.id,raw.id);
  console.log('PASS: documentation extraction retains the global initiative list and binds approved Foundation work before deduplication.');
 }finally{global.fetch=originalFetch;}

 }finally{await db.query('ROLLBACK');db.release();}})().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(()=>pool.end());

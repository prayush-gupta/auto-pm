const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const engine=require('./engine.cjs'),bulk=require('./bulk-story-review.cjs'),{review}=require('./story-review.cjs'),{hash}=require('../planning-modes.cjs');
const pool=new Pool({host:process.env.PGHOST||'postgres',database:process.env.PGDATABASE||'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD});
(async()=>{const db=await pool.connect();try{
 await db.query('BEGIN');const project=randomUUID(),parent=randomUUID();
 const content={planningAcceptanceTest:true,approved:[{id:'source',title:'Requirements',text:'Users submit requests and receive confirmations.'}]};
 await db.query('INSERT INTO pm_workspace.features(id,name,content) VALUES($1,$2,$3)',[project,'Bulk review rollback fixture',content]);
 const sources=engine.sourceSnapshot({content}),snapshot={sources,sourceHash:hash(sources),sections:engine.sections(sources,1000)};
 const epics=[1,2,3].map(n=>({id:randomUUID(),title:'Epic '+n})),parentOutput={epics,uncertainty:[]},parentRevision=hash(parentOutput);
 await db.query("INSERT INTO pm_proposal.runs(id,project,stage,snapshot,state,output,revision,approval) VALUES($1,$2,'consolidation',$3,'complete',$4,$5,$6)",[parent,project,snapshot,parentOutput,parentRevision,{revision:parentRevision}]);
 const plans=[];
 for(const [i,epic] of epics.entries()){
  const id=randomUUID(),output={stories:[1,2].map(n=>({id:randomUUID(),title:'Story '+n,outcome:'User receives confirmation',references:[{sectionId:snapshot.sections[0].sectionId}],dependencies:[],uncertainty:[],parentId:epic.id})),uncertainty:i===2?[{issue:'Assume sign-in is required',affectedItems:[],references:[],approvalRequired:true}]:[]};
  const revision=hash(output);plans.push({id,revision});
  if(i===2)await assert.rejects(bulk.preview(db,parent),/Complete the current story plan/);
  await db.query("INSERT INTO pm_proposal.runs(id,project,parent,stage,snapshot,state,output,revision) VALUES($1,$2,$3,'stories',$4,'complete',$5,$6)",[id,project,parent,{...snapshot,epic,parentRevision},output,revision]);
 }
 let summary=await bulk.preview(db,parent);assert.equal(summary.plans.length,3);assert.equal(summary.plans.reduce((n,p)=>n+p.pending,0),6);
 const input={parentRevision,plans,acceptUncertainty:true};
 await assert.rejects(bulk.approveAll(db,parent,{...input,plans:plans.slice(0,2)},'fixture'),/STALE/);
 await assert.rejects(bulk.approveAll(db,parent,{...input,plans:plans.map((p,i)=>i===2?{...p,revision:'old'}:p)},'fixture'),/STALE/);
 await assert.rejects(bulk.approveAll(db,parent,{...input,acceptUncertainty:false},'fixture'),/assumption/);
 for(const plan of plans)assert.equal((await engine.run(db,plan.id)).approval,null);
 const first=await engine.run(db,plans[0].id);await review(db,first.id,{action:'approve',revision:first.revision,storyIds:[first.output.stories[0].id]},'fixture');
 let result=await bulk.approveAll(db,parent,input,'fixture');assert.equal(result.approvedCount,5);assert.equal(result.total,6);assert(result.plans.every(r=>r.approval.revision===r.revision));
 result=await bulk.approveAll(db,parent,input,'fixture');assert.equal(result.approvedCount,0);
 summary=await bulk.preview(db,parent);assert(summary.plans.every(p=>p.pending===0&&p.uncertainty.length===0));
 const last=await engine.run(db,plans[2].id);await review(db,last.id,{action:'edit',revision:last.revision,storyId:last.output.stories[0].id,title:'Updated story',outcome:'Updated outcome'},'fixture');
 await assert.rejects(bulk.approveAll(db,parent,input,'fixture'),/STALE/);assert.equal((await engine.run(db,last.id)).approval,null);
 await db.query("UPDATE pm_workspace.features SET content=jsonb_set(content,'{approved,0,text}',to_jsonb('New source'::text)) WHERE id=$1",[project]);
 await assert.rejects(bulk.preview(db,parent),/STALE/);
 console.log('PASS all-Epic preview, missing-plan rejection, exact revision/set validation, consent preflight without partial writes, existing approval preservation, one-shot approval, idempotent retry, stale edit/source rejection');
}finally{await db.query('ROLLBACK');db.release();}})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>pool.end());

'use strict';
// PostgreSQL contract/integration test: all database writes roll back; tracker is
// an in-memory OpenProject adapter (no live tracker writes).
const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto'),{Pool}=require('pg');
const engine=require('./engine.cjs'),bulk=require('./bulk-story-review.cjs'),pub=require('./publication.cjs'),v=require('./verified-plan.cjs'),{hash}=require('../planning-modes.cjs');
const pool=new Pool({host:process.env.PGHOST||'postgres',database:process.env.PGDATABASE||'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD});
(async()=>{const db=await pool.connect();try{
 await db.query('BEGIN');const project=randomUUID(),parent=randomUUID(),content={planningAcceptanceTest:true,approved:[{id:'source',title:'Requirements',text:'Configure build and deliver addition.'}],settings:{openProjectId:17}};
 await db.query('INSERT INTO pm_workspace.features(id,name,content) VALUES($1,$2,$3)',[project,'Verified delivery rollback fixture',content]);
 const sources=engine.sourceSnapshot({content}),snapshot={sources,sourceHash:hash(sources),sections:engine.sections(sources,1000)};
 const epics=[{id:randomUUID(),title:'Build',kind:'foundation'},{id:randomUUID(),title:'Addition'}].map(e=>({...e,purpose:e.title,scope:[e.title],references:[{sectionId:snapshot.sections[0].sectionId}],storyGuidance:'',uncertainty:[]}));
 const output={epics,uncertainty:[]},revision=hash(output);
 await db.query("INSERT INTO pm_proposal.runs(id,project,stage,snapshot,state,output,revision,approval) VALUES($1,$2,'consolidation',$3,'complete',$4,$5,$6)",[parent,project,snapshot,output,revision,{revision}]);
 const plans=[];
 for(const [i,epic] of epics.entries()){
  const id=randomUUID(),story={id:randomUUID(),title:i?'Add numbers':'Build repository',outcome:i?'Display sum of two inputs':'Configure the reproducible repository build',references:epic.references,dependencies:i?[plans[0].output.stories[0].id]:[],acceptanceCriteria:[i?'2 + 3 = 5':'Clean checkout builds'],requirementIds:[],uncertainty:[],parentId:epic.id};
  const output={stories:[story],uncertainty:[]},revision=hash(output);plans.push({id,revision,output});
  await db.query("INSERT INTO pm_proposal.runs(id,project,parent,stage,snapshot,state,output,revision) VALUES($1,$2,$3,'stories',$4,'complete',$5,$6)",[id,project,parent,{...snapshot,epic,parentRevision:hash({epics,uncertainty:[]})},output,revision]);
 }
 const input={parentRevision:revision,plans:plans.map(({id,revision})=>({id,revision})),acceptUncertainty:true};
 const invalid=structuredClone(plans[1].output);invalid.stories[0].dependencies=['missing-component'];
 await db.query('UPDATE pm_proposal.runs SET output=$2 WHERE id=$1',[plans[1].id,invalid]);
 await assert.rejects(bulk.approveAll(db,parent,input,'fixture'),/Delivery plan blocked/);
 assert.equal((await engine.run(db,plans[0].id)).approval,null);
 await db.query('UPDATE pm_proposal.runs SET output=$2 WHERE id=$1',[plans[1].id,plans[1].output]);
 const approved=await bulk.approveAll(db,parent,input,'fixture');assert.equal(approved.approvedCount,2);
 const before=(await v.load(db,parent)).validation;
 const rows=[],relations=[];let nextId=100,posts=0,relationPosts=0;
 const link=id=>({href:'/api/v3/work_packages/'+id});
 const call=async(method,path,body)=>{
  if(method==='GET'&&path.endsWith('/types'))return {_embedded:{elements:[{id:1,name:'Epic'},{id:2,name:'User story'}]}};
  if(method==='GET'&&path==='/api/v3/statuses')return {_embedded:{elements:[{id:1,name:'Idea'}]}};
  if(method==='GET'&&path.includes('/relations')){const id=Number(path.split('/')[4]);return {_embedded:{elements:relations.filter(r=>[r._links.from.href,r._links.to.href].includes(link(id).href))}};}
  if(method==='POST'&&path.includes('/relations')){relationPosts++;const id=Number(path.split('/')[4]),r={id:relationPosts,type:body.type,_links:{from:link(id),to:body._links.to}};relations.push(r);return r;}
  if(method==='GET'&&path.includes('/projects/17/work_packages'))return {_embedded:{elements:rows}};
  if(method==='POST'&&path==='/api/v3/work_packages'){posts++;const row={id:nextId++,lockVersion:0,...body};rows.push(row);return row;}
  if(method==='GET'&&path.startsWith('/api/v3/work_packages/'))return rows.find(r=>r.id===Number(path.split('/')[4]));
  throw Error(method+' '+path);
 };
 const partial=await pub.publish(db,plans[1].id,call);assert.equal(partial.state,'partial');assert.equal(rows.length,2);
 assert.equal((await pub.publish(db,plans[0].id,call)).state,'complete');
 assert.equal((await pub.publish(db,plans[1].id,call)).state,'complete');
 assert.equal(posts,4);assert.equal(relationPosts,1);
 await pub.publish(db,plans[1].id,call);assert.equal(posts,4);assert.equal(relationPosts,1);
 assert.equal((await engine.run(db,plans[1].id)).approval.publication.deliveryRevision,before.revision);
 const published=rows.find(r=>r.description.raw.includes(plans[1].output.stories[0].id));published.subject='Manual edit';
 assert.equal((await pub.publish(db,plans[1].id,call)).state,'partial');assert.equal(published.subject,'Manual edit');
 console.log('PASS PostgreSQL: blocked bulk approval, exact project graph approval, partial publication/resume, no duplicate packages/relations, native read-back, manual edits preserved; transaction rolled back.');
}finally{await db.query('ROLLBACK');db.release();}})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>pool.end());

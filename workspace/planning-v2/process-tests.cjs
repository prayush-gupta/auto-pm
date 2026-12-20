const {Pool}=require('pg'),{randomUUID}=require('node:crypto'),{fork}=require('node:child_process'),assert=require('node:assert/strict');
const e=require('./engine.cjs'),pub=require('./publication.cjs');
const pool=new Pool({host:'postgres',database:'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD});
const proposal=input=>({epics:[{title:'Process recovery acceptance',purpose:'Check durable planning',scope:['Durable result'],exclusions:['Grooming'],references:input.sections.map(x=>({sectionId:x.sectionId})),storyGuidance:'Brief outcomes',uncertainty:[]}],uncertainty:[]});
(async()=>{
 const db=await pool.connect();
 try{
  if(process.argv[2]==='child'){
   const mode=process.argv[3],id=process.argv[4];
   if(mode==='planning'){let calls=0;await e.execute(db,id,async(key,input)=>{if(++calls===2){process.send('ready');await new Promise(()=>{});}return proposal(input);});}
   else await pub.publish(db,id,pub.client(),async()=>{process.send('ready');await new Promise(()=>{});});return;
  }
  const project=randomUUID();await db.query('INSERT INTO pm_workspace.features(id,name,content) VALUES($1,$2,$3)',[project,'Process interruption acceptance',{planningAcceptanceTest:true,approved:[{id:'test',title:'Recovery',text:Array.from({length:6},(_,i)=>('Distinct source '+i+' ').repeat(30)).join('\n\n')}]}]);
  let run=await e.start(db,project,'epics');run.snapshot.config.sourceCap=200;run.snapshot.sections=e.sections(run.snapshot.sources,200);await db.query('UPDATE pm_proposal.runs SET snapshot=$2 WHERE id=$1',[run.id,run.snapshot]);
  async function kill(mode,id){const child=fork(__filename,['child',mode,id],{stdio:['ignore','inherit','inherit','ipc']});await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('Child did not reach interruption point'));},60000);child.once('message',()=>{clearTimeout(timer);child.kill('SIGKILL');});child.once('exit',(code,signal)=>signal==='SIGKILL'?resolve():reject(Error('Child exited before kill '+code)));});}
  await kill('planning',run.id);const resumed=await e.execute(db,run.id,async(key,input)=>key==='merge'?{epics:input.proposals.flatMap(p=>p.epics),uncertainty:[]}:proposal(input));assert.equal(resumed.state,'complete');console.log('PASS actual SIGKILL during planning preserves completed batches');
  const storyId=process.env.ACCEPTANCE_STORY_RUN;
  if(storyId){
   // Clone an approved story plan into a dedicated test project while preserving Nodalera source snapshots.
   const original=await e.run(db,storyId),parent=await e.run(db,original.parent),p=await e.project(db,original.project);
   const cloneProject=randomUUID(),content=structuredClone(p.content);delete content.outlineIdentity;content.planningAcceptanceTest=true;await db.query('INSERT INTO pm_workspace.features(id,name,content) VALUES($1,$2,$3)',[cloneProject,'Nodalera publication interruption acceptance',content]);
   const parentId=randomUUID(),output=structuredClone(parent.output),selected=output.epics.find(x=>x.id===original.snapshot.epic.id);output.epics=[selected];selected.id=randomUUID();selected.title='[Acceptance recovery] '+selected.title;const {hash}=require('../planning-modes.cjs'),revision=hash(output);
   await db.query("INSERT INTO pm_proposal.runs(id,project,stage,snapshot,state,output,revision,approval) VALUES($1,$2,'consolidation',$3,'complete',$4,$5,$6)",[parentId,cloneProject,parent.snapshot,output,revision,{revision,actor:'planning-v2-test-admin',testAction:true}]);
   const id=randomUUID(),storyOutput=structuredClone(original.output);storyOutput.stories=storyOutput.stories.slice(0,2).map(x=>({...x,id:randomUUID(),parentId:selected.id,title:'[Acceptance recovery] '+x.title}));const storySnapshot={...original.snapshot,parentRevision:revision,epic:selected},storyRevision=hash(storyOutput);
   await db.query("INSERT INTO pm_proposal.runs(id,project,stage,parent,snapshot,state,output,revision,approval) VALUES($1,$2,'stories',$3,$4,'complete',$5,$6,$7)",[id,cloneProject,parentId,storySnapshot,storyOutput,storyRevision,{revision:storyRevision,actor:'planning-v2-test-admin',testAction:true}]);
   await kill('publication',id);const first=await pub.publish(db,id);assert.equal(first.state,'complete');const second=await pub.publish(db,id);assert.deepEqual(first.receipts,second.receipts);console.log('PASS actual SIGKILL during live OpenProject publication; retry creates no duplicates',JSON.stringify(first.receipts));
   const call=pub.client(),story=await call('GET','/api/v3/work_packages/'+first.receipts[1].trackerId);await call('PATCH','/api/v3/work_packages/'+story.id,{lockVersion:story.lockVersion,subject:story.subject+' externally edited'});const conflict=await pub.publish(db,id);assert.equal(conflict.state,'partial');assert.match(conflict.error,/edited externally/);console.log('PASS live OpenProject external edit preserved and conflict surfaced');
  }
 }finally{db.release();}
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>pool.end());

const {Pool}=require('pg'),fs=require('node:fs'),crypto=require('node:crypto'),auth=require('../access.cjs');
const pool=new Pool({host:'postgres',database:'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD});
const report={startedAt:new Date().toISOString(),actions:[],checks:[]};
let cookie='';const root='http://localhost:8780';
async function api(route,input){const response=await fetch(root+'/api/'+route,{method:input?'POST':'GET',headers:{Origin:root,'Content-Type':'application/json',Cookie:cookie},body:input?JSON.stringify(input):undefined});if(response.headers.get('set-cookie'))cookie=response.headers.get('set-cookie').split(';')[0];const data=await response.json();if(!response.ok)throw Error(route+': '+JSON.stringify(data));return data;}
const record=(name,data)=>{report.actions.push({name,at:new Date().toISOString(),...data});console.log(name,JSON.stringify(data||{}));};
async function wait(id){for(let i=0;i<1800;i++){const r=await api('runs/'+id);if(r.state==='complete')return r;if(r.state==='failed'&&i>2)throw Error(JSON.stringify(r.progress));if(i%15===0)record('progress',{id,progress:r.progress});await new Promise(resolve=>setTimeout(resolve,2000));}throw Error('Acceptance polling window exceeded');}
(async()=>{
 const password=crypto.randomBytes(24).toString('hex');
 for(const role of ['admin','member'])await auth.configure(pool,{action:'user',login:'planning-v2-test-'+role,role,password},{admin:true});
 await api('login',{login:'planning-v2-test-admin',password});record('test_admin_login');
 const projects=await api('projects'),project=projects.find(p=>p.id==='48b85c51-7def-47d4-b0d4-0a600a3ebb96');if(!project)throw Error('Nodalera missing');
 const started=process.env.AUTO_PM_ACCEPTANCE_RESUME_RUN?await api('runs/'+process.env.AUTO_PM_ACCEPTANCE_RESUME_RUN):await api('runs',{project:project.id,stage:'epics'});if(process.env.AUTO_PM_ACCEPTANCE_RESUME_RUN)await api('runs/'+started.id+'/resume',{});record('nodalera_epic_started',{id:started.id});
 const epic=await wait(started.id);report.checks.push({name:'Nodalera real Epic proposal',pass:true,run:epic.id,count:epic.output.epics.length});
 await api('runs/'+epic.id+'/approve',{revision:epic.revision,acceptUncertainty:true});record('simulated_user_review_and_approval',{run:epic.id,revision:epic.revision,actor:'planning-v2-test-admin'});
 const grouping=await api('runs',{project:project.id,stage:'consolidation'});const consolidated=await wait(grouping.id);await api('runs/'+consolidated.id+'/approve',{revision:consolidated.revision,acceptUncertainty:true});record('simulated_consolidation_review_and_approval',{run:consolidated.id,count:consolidated.output.epics.length});
 const story=process.env.AUTO_PM_ACCEPTANCE_STORY_RUN?await api('runs/'+process.env.AUTO_PM_ACCEPTANCE_STORY_RUN):await api('runs',{project:project.id,stage:'stories',epicId:consolidated.output.epics[0].id});record('story_started',{id:story.id});
 const planned=await wait(story.id);report.checks.push({name:'Nodalera real Story Planning',pass:true,run:planned.id,count:planned.output.stories.length});
 await api('runs/'+planned.id+'/approve',{revision:planned.revision,acceptUncertainty:true});record('simulated_user_review_and_publication_approval',{run:planned.id,revision:planned.revision});
 const preview=await api('runs/'+planned.id+'/preview',{});record('publication_preview',{projectId:preview.projectId});
 const published=await api('runs/'+planned.id+'/publish',{});if(published.state!=='complete')throw Error(JSON.stringify(published));report.checks.push({name:'Live publication hierarchy and Idea',pass:true,...published});
 const retried=await api('runs/'+planned.id+'/publish',{});if(retried.state!=='complete'||JSON.stringify(retried.receipts)!==JSON.stringify(published.receipts))throw Error('Publication retry mismatch');report.checks.push({name:'Live idempotent retry',pass:true});
 report.stage='core-passed';
})().catch(error=>{report.error=error.message;report.stage='failed';console.error(error);process.exitCode=1;}).finally(async()=>{report.finishedAt=new Date().toISOString();console.log('REPORT',JSON.stringify(report));await pool.end();});

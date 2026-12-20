const {Pool}=require('pg'),{randomBytes}=require('node:crypto'),auth=require('../access.cjs');
const pool=new Pool({host:'postgres',database:'auto_pm_journey',user:'autopm_p3_reviewer',password:process.env.REVIEWER_PASSWORD});
let cookie='';const root='http://localhost:8780',login='planning-journey-check';
async function api(route,input){const r=await fetch(root+'/api/'+route,{method:input?'POST':'GET',headers:{Origin:root,'Content-Type':'application/json',Cookie:cookie},body:input?JSON.stringify(input):undefined});if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];return {status:r.status,data:await r.json()};}
(async()=>{
 const password=randomBytes(24).toString('hex');await auth.configure(pool,{action:'user',login,role:'admin',password},{admin:true});
 let response=await api('login',{login,password});if(response.status!==200)throw Error('Login failed');
 response=await api('runs/00000000-0000-0000-0000-000000000000/publish',{});if(response.status!==403)throw Error('Publication guard failed');console.log('PASS direct publication API blocked',JSON.stringify(response.data));
 const existing=(await api('runs?project=48b85c51-7def-47d4-b0d4-0a600a3ebb96')).data.find(r=>r.stage==='consolidation'&&['complete','running','queued','draft','failed'].includes(r.state)&&!r.stale);
 response=existing?{status:202,data:existing}:await api('runs',{project:'48b85c51-7def-47d4-b0d4-0a600a3ebb96',stage:'consolidation'});if(response.status!==202)throw Error(JSON.stringify(response));
 const id=response.data.id;if(response.data.state==='failed')await api('runs/'+id+'/resume',{});console.log('CONSOLIDATION_RUN',id);
 for(let i=0;i<420;i++){const r=(await api('runs/'+id)).data;if(r.state==='complete'){console.log('PASS live consolidation',JSON.stringify({id,groups:r.output.epics.length,coverage:r.output.consolidationCoverage,titles:r.output.epics.map(e=>e.title),approved:Boolean(r.approval)}));return;}if(r.state==='failed')throw Error(JSON.stringify(r.progress));if(i%15===0)console.log('PROGRESS',JSON.stringify(r.progress));await new Promise(resolve=>setTimeout(resolve,2000));}throw Error('Check window exceeded');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{await pool.query('UPDATE pm_workspace.users SET enabled=false WHERE login=$1',[login]);await pool.query('DELETE FROM pm_workspace.sessions WHERE login=$1',[login]);await pool.end();});

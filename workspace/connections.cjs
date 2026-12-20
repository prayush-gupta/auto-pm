const crypto=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const local=new AsyncLocalStorage();
const defaults={workspace_path:'autopm-project3-workspace',feedback_path:'autopm-project3-feedback',snapshots_path:'auto-pm-p3-snapshots'};
const cipherKey=()=>crypto.scryptSync(process.env.REVIEWER_PASSWORD,'auto-pm-project-bindings-v1',32);
function seal(value){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',cipherKey(),iv),data=Buffer.concat([c.update(value,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),data]).toString('base64')}
function open(value){const b=Buffer.from(value,'base64'),c=crypto.createDecipheriv('aes-256-gcm',cipherKey(),b.subarray(0,12));c.setAuthTag(b.subarray(12,28));return Buffer.concat([c.update(b.subarray(28)),c.final()]).toString('utf8')}
const unconfigured={workspace_path:null,feedback_path:null,snapshots_path:null,unconfigured:true};
async function projectProfile(db,id){
 return (await db.query('SELECT workspace_path,feedback_path,snapshots_path,sealed FROM pm_workspace.project_connections WHERE project=$1',[id])).rows[0]||unconfigured;
}
async function profile(db,id){
 if(process.env.AUTO_PM_IAM_MODE==='enforce'){
  const feature=(await db.query('SELECT parent_project_id FROM pm_workspace.features WHERE id=$1',[id])).rows[0];
  if(!feature)throw Error('Feature connection scope unavailable.');
  if(feature.parent_project_id)return projectProfile(db,feature.parent_project_id);
 }
 const r=(await db.query('SELECT * FROM pm_workspace.connection_profiles WHERE project=$1',[id])).rows[0];return r||defaults}
function metadata(p){return {...Object.fromEntries(Object.keys(defaults).map(k=>[k,p[k]])),custom:!!p.sealed}}
async function configure(db,id,b,{parent=false}={}){
 const relation=parent?'pm_workspace.project_connections':'pm_workspace.connection_profiles';
 if(b.inherit){await db.query(`DELETE FROM ${relation} WHERE project=$1`,[id]);return}
 const paths=Object.keys(defaults).map(k=>b[k]);
 if(paths.some(s=>typeof s!=='string'||!/^[a-z0-9_-]{1,100}$/i.test(s)))throw Error('Use workflow path names without slashes.');
 const prior=await (parent?projectProfile(db,id):profile(db,id));
 const secret=b.key?seal(b.key):prior.sealed;
 if(!secret)throw Error('Enter the key for the project workflows.');
 await db.query(`INSERT INTO ${relation} VALUES($1,$2,$3,$4,$5) ON CONFLICT(project) DO UPDATE SET workspace_path=excluded.workspace_path,feedback_path=excluded.feedback_path,snapshots_path=excluded.snapshots_path,sealed=excluded.sealed`,[id,...paths,secret]);
}
function request(p,kind){if(p.unconfigured)throw Error('Configure the parent Project connection first.');const base=require('./runtime.cjs').current().n8nUrl||process.env.N8N_URL||'http://host.docker.internal:5678';return [base+'/webhook/'+p[kind+'_path'],{'X-AutoPM-Key':p.sealed?open(p.sealed):process.env.WORKSPACE_BRIDGE_KEY}]}
module.exports={seal,open,profile,projectProfile,configure,metadata,request,local,defaults};

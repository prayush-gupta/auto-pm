const crypto=require('node:crypto');
const {promisify}=require('node:util');
const derive=promisify(crypto.scrypt);
const digest=v=>crypto.createHash('sha256').update(v).digest('hex');
function token(req){return /(?:^|;\s*)autopm_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie||'')?.[1]||''}
async function access(pool,req){
 if(process.env.AUTO_PM_IAM_MODE==='enforce')return require('./iam/context.cjs').storage.getStore()?.identity||{allowed:false,admin:false};
 const r=await pool.query("SELECT a.title,a.require_login,u.login,u.role FROM pm_workspace.app_config a LEFT JOIN pm_workspace.sessions s ON s.key=$1 AND s.expires>now() LEFT JOIN pm_workspace.users u ON u.login=s.login AND u.enabled WHERE a.id=1",[digest(token(req))]);
 const a=r.rows[0];return {...a,allowed:!!a?.login,admin:!!a?.login&&a.role==='admin'};
}
async function login(pool,body,res){
 if(process.env.AUTO_PM_IAM_MODE==='enforce')throw Error('Use managed identity sign-in.');
 const user=(await pool.query('SELECT * FROM pm_workspace.users WHERE login=$1 AND enabled',[String(body.login).trim().toLowerCase()])).rows[0];
 const val=await derive(String(body.password||''),user?.salt||'unknown-autopm-user',64);
 if(!user||!crypto.timingSafeEqual(val,Buffer.from(user.hash,'hex')))throw Error('Invalid sign-in.');
 const key=crypto.randomBytes(32).toString('hex');
 await pool.query("INSERT INTO pm_workspace.sessions VALUES($1,$2,$3)",[digest(key),user.login,require('./timeout-policy.cjs').date('security.session')]);
 const age=require('./timeout-policy.cjs').seconds('security.session');
 res.setHeader('Set-Cookie','autopm_session='+key+'; HttpOnly; SameSite=Strict; Path=/'+(age===null?'':'; Max-Age='+Math.ceil(age)));
}
async function configure(pool,body,a){
 if(process.env.AUTO_PM_IAM_MODE==='enforce'&&['user','disable'].includes(body.action))throw Error('Use managed access administration.');
 if(!a.admin)throw Error('Administrator access required.');
 const db=await pool.connect();let pendingRuntime;
 try{
  await db.query('BEGIN');await db.query('SELECT id FROM pm_workspace.app_config WHERE id=1 FOR UPDATE');
  if(body.action==='user'){
   const name=String(body.login||'').trim().toLowerCase();
   if(!/^[a-z0-9._@-]{2,80}$/.test(name)||!['member','admin'].includes(body.role)||typeof body.password!=='string'||body.password.length<12)throw Error('Enter a login, role and password of at least 12 characters.');
   const salt=crypto.randomBytes(16).toString('hex'),hash=(await derive(body.password,salt,64)).toString('hex');
   await db.query('INSERT INTO pm_workspace.users(login,role,salt,hash) VALUES($1,$2,$3,$4) ON CONFLICT(login) DO UPDATE SET role=excluded.role,salt=excluded.salt,hash=excluded.hash,enabled=true',[name,body.role,salt,hash]);
   await db.query('DELETE FROM pm_workspace.sessions WHERE login=$1',[name]);
  }else if(body.action==='disable'){
   await db.query('UPDATE pm_workspace.users SET enabled=false WHERE login=$1',[body.login]);
   await db.query('DELETE FROM pm_workspace.sessions WHERE login=$1',[body.login]);
  }else if(body.action==='removeLocalRegistration'){
   const runtime=require('./runtime.cjs');
   const {rows:[row]}=await db.query('SELECT settings FROM pm_workspace.app_config WHERE id=1');
   const current=runtime.normalize(row.settings);
   const item=current.localArtifacts.find(i=>i.name===body.name&&i.revision===body.revision);
   if(!item||body.confirmed!==true)throw Error('Confirm the current registration before removal.');
   const tag=item.name.replace(/:latest$/,'');
   if(current.localArtifacts.some(i=>i!==item&&i.id===item.id)||
      JSON.stringify({...current,localArtifacts:[]}).includes(tag))
    throw Error('This model is configured or shares registered weights.');
   // Refuse partial inventory under scoped RLS. Do not delete any blobs or Ollama tags.
   const {rows:[access]}=await db.query(`SELECT NOT row_security_active('pm_workspace.features')
     OR pg_has_role(current_user,'iam_provisioner','USAGE') AS complete`);
   if(!access.complete)throw Error('Full assignment visibility is required to remove a registration.');
   const used=await db.query(`SELECT 1 FROM pm_workspace.features
    WHERE strpos(content::text,$1)>0 OR strpos(content::text,$2)>0 LIMIT 1`,[tag,item.id]);
   if(used.rowCount)throw Error('A Feature still references this model.');
   pendingRuntime=runtime.normalize({...current,localArtifacts:current.localArtifacts.filter(i=>i!==item)});
   await runtime.persist(db,pendingRuntime);
  }else if(body.action==='reuseLocalModels'){
   const runtime=require('./runtime.cjs');
   const row=(await db.query('SELECT settings FROM pm_workspace.app_config WHERE id=1')).rows[0];
   if(runtime.normalize(row.settings).ollamaUrl!==body.source)throw Error('Ollama address changed. Refresh and retry.');
   const byName=new Map((row.settings.localArtifacts||[]).map(item=>[item.name,item]));
   for(const item of body.entries)byName.set(item.name,item);
   pendingRuntime=runtime.normalize({...row.settings,localArtifacts:[...byName.values()]});
   await runtime.persist(db,pendingRuntime);
  }else if(body.action==='runtime'){
   const runtime=require('./runtime.cjs');
   if(Object.hasOwn(body.runtime||{},'localArtifacts'))throw Error('Use Reuse installed models to register weights.');
   pendingRuntime=runtime.mergeIncoming(body.runtime||{});
   await runtime.persist(db,pendingRuntime);
  }else{
   if(typeof body.title!=='string'||!body.title.trim()||body.title.length>80||body.require_login!==true)throw Error('Application sign-in is required.');
   await db.query('UPDATE pm_workspace.app_config SET title=$1,require_login=$2 WHERE id=1',[body.title.trim(),body.require_login]);
  }
  if(process.env.AUTO_PM_IAM_MODE!=='enforce'&&!(await db.query("SELECT 1 FROM pm_workspace.users WHERE role='admin' AND enabled LIMIT 1")).rowCount && (await db.query('SELECT require_login FROM pm_workspace.app_config')).rows[0].require_login)throw Error('An enabled administrator is required before requiring sign-in.');
  await db.query('COMMIT');
  if(pendingRuntime)require('./runtime.cjs').setCurrent(pendingRuntime);
 }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
}
module.exports={access,login,configure,token,digest};

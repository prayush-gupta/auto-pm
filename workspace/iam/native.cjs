'use strict';
// Native passwords and opaque sessions; project roles and audit IDs are unchanged.
const crypto=require('node:crypto'),{promisify}=require('node:util');
const derive=promisify(crypto.scrypt),{transaction,snapshot}=require('./transaction.cjs');
const audit=require('./audit.cjs');
const ISSUER='urn:autopm:local';
async function password(value){
 if(typeof value!=='string'||value.length<12||value.length>1024)throw Object.assign(Error('Use a password of 12–1024 characters.'),{code:'IAM_VALIDATION'});
 const salt=crypto.randomBytes(16).toString('hex');return {salt,hash:(await derive(value,salt,64)).toString('hex')};
}
async function link(db,id){await db.query(`INSERT INTO iam.provider_links(user_id,issuer,subject,enabled,verified_at)
 VALUES($1::uuid,$2,$1::text,true,now()) ON CONFLICT(issuer,subject) DO UPDATE SET enabled=true,verified_at=now()`,[id,ISSUER]);}
async function refresh(db,previous){return previous;}
function cookie(origin,value,maxAge){const secure=new URL(origin).protocol==='https:',age=maxAge===0?0:require('../timeout-policy.cjs').seconds('security.session');return (secure?'__Host-autopm_iam':'autopm_local')+'='+value+'; HttpOnly; SameSite=Strict; Path=/'+(age===null?'':'; Max-Age='+Math.ceil(age))+(secure?'; Secure':'');}
function createLogin({pool,origin}){
 // Bound password derivation work and attempts; never log credentials.
 const attempts=new Map();let active=0;
 return async(req,res,body)=>{
  const now=Date.now(),address=req.socket?.remoteAddress||'local';
  for(const [key,item]of attempts)if(item.until<=now)attempts.delete(key);
  const item=attempts.get(address)||{count:0,until:now+60000};
  if(active>=4||item.count>=20||attempts.size>=10000)throw Object.assign(Error('Too many sign-in attempts. Retry shortly.'),{status:429});
  item.count++;attempts.set(address,item);active++;
  try{
   const login=String(body.login||'').trim().toLowerCase();
   if(typeof body.password!=='string'||body.password.length>1024)throw Object.assign(Error('Invalid sign-in.'),{status:401});
   const user=(await pool.query("SELECT identity_id,login,salt,hash FROM pm_workspace.users WHERE login=$1 AND enabled AND lifecycle='active' AND NOT protected_recovery AND identity_type='human'",[login])).rows[0];
   const actual=await derive(body.password,user?.salt||'unknown-autopm-user',64),expected=Buffer.from(user?.hash||'','hex');
   if(!user||expected.length!==actual.length||!crypto.timingSafeEqual(actual,expected))throw Object.assign(Error('Invalid sign-in.'),{status:401});
   const token=crypto.randomBytes(32).toString('hex'),digest=crypto.createHash('sha256').update(token).digest('hex');
   await transaction(pool,async db=>{
    // Serialize with user suspension/password reset during password derivation.
    const current=(await db.query("SELECT 1 FROM pm_workspace.users WHERE identity_id=$1 AND enabled AND lifecycle='active' AND hash=$2 FOR UPDATE",[user.identity_id,user.hash])).rowCount;
    if(!current)throw Object.assign(Error('Invalid sign-in.'),{status:401});
    await link(db,user.identity_id);
    await db.query(`INSERT INTO iam.sessions(user_id,issuer,subject,provider_session_ref,cookie_hash,expires_at,authenticated_at,verified_at,authentication_method)
     VALUES($1::uuid,$2,$1::text,'local',$3,$4,now(),now(),'local')`,[user.identity_id,ISSUER,digest,require('../timeout-policy.cjs').date('security.session')]);
    const grants=(await db.query('SELECT id,workspace_id FROM pm_workspace.features WHERE workspace_id IS NOT NULL')).rows;
    const session=(await db.query('SELECT id FROM iam.sessions WHERE cookie_hash=$1',[digest])).rows[0];
    const state=await snapshot(db,user.identity_id,session.id),{evaluate}=require('./policy.cjs');
    // Resolve the accessible portfolio at sign-in. Server-side RLS still enforces current grants.
    const projects=grants.filter(p=>evaluate(state,{operation:'content.view',scope:{projectId:p.id,workspaceId:p.workspace_id},interfaceAction:true}).allowed);
    await audit.append(db,{actorId:user.identity_id,operation:'authentication.login',decision:'succeeded',correlationId:crypto.randomUUID(),payload:{count:projects.length}});
   });
   res.setHeader('Set-Cookie',cookie(origin,token));return {ok:true};
  }finally{active--;}
 };
}
function createRuntime({pool,env}){
 const origin=env.IAM_PUBLIC_ORIGIN;
 const bindings=require('./configuration.cjs').bindings(env,{pool});
 const admin=require('./admin.cjs').createAdmin({pool,refreshProvider:refresh,nativeAuthentication:true,adapters:bindings.adapters});
 const worker=require('./provisioning.cjs').createWorker({pool,adapters:bindings.adapters,refreshProvider:refresh});
 let busy=false;const timer=setInterval(async()=>{if(busy)return;busy=true;try{await worker.runOne();}catch{console.error('Connected account synchronisation unavailable');}finally{busy=false;}},5000);timer.unref();
 const http=require('./http.cjs').createHandler({origin,pool,admin,audit:audit.append,nativeAuthentication:true});
 const intelligence=env.AUTO_PM_IAM_INTELLIGENCE==='1'?require('../intelligence/runtime.cjs').createRuntime({pool,refreshProvider:refresh,env}):null;
 return {control:pool,admin,http,refreshProvider:refresh,intelligence,login:createLogin({pool,origin}),nativeAuthentication:true,
  folderRag:require('../folder-rag-http.cjs').managed({pool,refreshProvider:refresh,origin})};
}
module.exports={password,link,refresh,cookie,createLogin,createRuntime,ISSUER};

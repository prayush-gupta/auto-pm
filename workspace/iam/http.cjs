'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sessions=require('./session.cjs'),{transaction}=require('./transaction.cjs');
function createHandler({origin,pool,admin,provider,audit,nativeAuthentication=false}) {
 const trusted=new URL(origin);if(!['http:','https:'].includes(trusted.protocol))throw Error('Invalid origin');
 const reply=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
 return async function handle(req,res){
  const url=new URL(req.url,origin),route=url.pathname;
  if(!route.startsWith('/api/iam/')&&!['/iam','/iam/','/iam/admin.js','/iam/admin.css','/iam/panel.html','/iam/action-controls.js'].includes(route))return false;
  if(req.headers.host!==trusted.host){reply(res,403,{error:'Unexpected origin'});return true;}
  let context,body={},correlationId=crypto.randomUUID();
  try {
   if(req.method==='GET'&&['/iam','/iam/'].includes(route)){res.writeHead(302,{'Location':'/#settings/users','Cache-Control':'no-store'});res.end();return true;}
   if(req.method==='GET'&&route.startsWith('/iam')){
    const file=route.endsWith('panel.html')?'panel.html':route.endsWith('action-controls.js')?'action-controls.js':route.endsWith('admin.js')?'admin.js':route.endsWith('admin.css')?'admin.css':'index.html';
    res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8',
     'Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",'X-Content-Type-Options':'nosniff'});
    res.end(fs.readFileSync(path.join(__dirname,'public',file)));return true;
   }
   if(route==='/api/iam/login'&&req.method==='GET'){
    if(nativeAuthentication){res.writeHead(302,{Location:'/', 'Cache-Control':'no-store'});res.end();return true;}
    if(!provider){reply(res,503,{error:'Identity provider unavailable'});return true;}
    const result=await provider.begin({stepUp:url.searchParams.get('step_up')==='1'});res.writeHead(302,{'Location':result.url,'Set-Cookie':result.browserCookie,'Cache-Control':'no-store'});res.end();return true;
   }
   if(route==='/api/iam/callback'&&req.method==='GET'){
    if(!provider)throw Error('Identity provider unavailable');
    const browserCookie=/(?:^|;\s*)__Host-autopm_oidc=([A-Za-z0-9_-]+)(?:;|$)/.exec(req.headers.cookie||'')?.[1];
    const result=await provider.finish({callbackUrl:url.href,browserCookie,correlationId:crypto.randomUUID()});
    res.writeHead(302,{'Location':'/#settings/users','Set-Cookie':[result.cookie,'__Host-autopm_oidc=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'],'Cache-Control':'no-store'});res.end();return true;
   }
   context=await sessions.resolve(pool,req);
   if(!context){reply(res,401,{error:'Sign in required'});return true;}
   await admin.prepare(context);
   body={};
   if(req.method==='POST'){
    if(req.headers.origin!==trusted.origin||req.headers['content-type']?.split(';')[0]!=='application/json'){reply(res,403,{error:'Same-origin JSON required'});return true;}
    let data='';for await(const chunk of req){data+=chunk;if(Buffer.byteLength(data)>65536)throw Error('Request too large');}body=data?JSON.parse(data):{};
   } else if(req.method!=='GET'){reply(res,405,{error:'Unsupported method'});return true;}
   let result;
   if(route==='/api/iam/session'&&req.method==='GET')result=await admin.session(context);
   else if(route==='/api/iam/permissions'&&req.method==='GET')result=await admin.permissions(context,{projectId:url.searchParams.get('project')});
   else if(route==='/api/iam/user-activity'&&req.method==='GET')result=await admin.userActivity(context,{userId:url.searchParams.get('user'),before:url.searchParams.get('before')});
   else if(route==='/api/iam/users'&&req.method==='GET')result=await admin.users(context);
   else if(route==='/api/iam/features'&&req.method==='GET')result=await admin.features(context);
   else if(route==='/api/iam/provisioning'&&req.method==='GET')result=await admin.provisioning(context);
   else if(route==='/api/iam/connected'&&req.method==='GET')result=await admin.connected(context);
   else if(route==='/api/iam/security'&&req.method==='GET')result=await admin.security(context);
   else if(req.method==='POST'&&['queueProvisioning','revokeSessions','retryProvisioning','execution','projectPolicy','serviceCreate','serviceGrant','serviceRevoke','password','invite','lifecycle','grant','revoke','preset','access','authorizeIndependently','reconcile','audit'].includes(route.slice('/api/iam/'.length)))result=await admin[route.slice('/api/iam/'.length)](context,body,correlationId);
   else if(route==='/api/iam/logout'&&req.method==='POST'){
    await transaction(pool,async db=>{await db.query('UPDATE iam.sessions SET revoked_at=now() WHERE id=$1',[context.sessionId]);await audit(db,{actorId:context.actorId,operation:'authentication.logout',decision:'allowed',correlationId,payload:{status:'revoked'}});});
    res.setHeader('Set-Cookie',nativeAuthentication?require('./native.cjs').cookie(origin,'',0):'__Host-autopm_iam=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');result={signedOut:true};
   } else {reply(res,404,{error:'Unknown IAM operation'});return true;}
   if(['users','projects','connected','provisioning','security','access'].includes(route.slice('/api/iam/'.length)))await transaction(pool,db=>audit(db,{actorId:context.actorId,operation:'administration.'+route.slice('/api/iam/'.length),decision:'succeeded',correlationId,payload:{status:'direct'}}));
   reply(res,200,result);
  } catch(error){
   const actions={invite:'users.invite',lifecycle:'users.lifecycle',password:'users.password.reset',revokeSessions:'users.sessions.revoke',grant:body?.capability?'capabilities.grant':'memberships.grant',revoke:body?.capability?'capabilities.revoke':'memberships.revoke',preset:'memberships.preset'};
   const operation=actions[route.slice('/api/iam/'.length)];
   if(context&&req.method==='POST'&&operation)try{await transaction(pool,db=>audit(db,{actorId:context.actorId,resource:/^[0-9a-f-]{36}$/i.test(body?.targetId||'')?body.targetId:null,operation,decision:'failed',correlationId,payload:{reasonCode:error.code||'REQUEST_FAILED'}}));}catch{console.error('User access failure audit unavailable');}
   console.error('IAM request failed',JSON.stringify({route,code:error.code||null,name:error.name,reason:error.reason||null,message:String(error.message||'').replace(/https?:\/\/\S+/g,'[URL]').replace(/[A-Za-z0-9_-]{32,}/g,'[redacted]').slice(0,200),causeCode:error.cause?.code||null}));if(route==='/api/iam/callback'){
    const expired=error.code==='IAM_LOGIN_EXPIRED';
    res.writeHead(expired?400:503,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Auto-PM</title><link rel="stylesheet" href="/style.css"></head><body><aside class="rail"><a class="brand" href="/">Auto-PM</a></aside><main class="shell"><h1>Sign in to Auto-PM</h1><section><h2>'+(expired?'This sign-in link has expired':'Sign-in could not be completed')+'</h2><p>'+(expired?'Sign-in return links can only be used once. Start a fresh sign-in to continue.':'Auto-PM could not finish verifying your sign-in. Start a fresh sign-in to try again.')+'</p><form action="/api/iam/login" method="get"><button class="primary">Continue to sign in</button></form></section></main></body></html>');return true;
   }if(error.code==='IAM_VALIDATION'){reply(res,400,{error:error.message});return true;}reply(res,error.code==='IAM_DENIED'||/denied|permission|Authentication|Step.up/i.test(error.message)?403:503,{error:'The request could not be authorized or completed. Refresh your sign-in and retry.'});}
  return true;
 };
}
module.exports={createHandler};

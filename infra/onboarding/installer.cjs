'use strict';

const http=require('node:http');
const fs=require('node:fs');
const {execFile,spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {timingSafeEqual}=require('node:crypto');
const {managed}=require('./tool-setup-manifest.cjs');
const exec=promisify(execFile);
const configuration=Object.fromEntries(fs.readFileSync('/installation/installer.env','utf8').trim().split('\n').map(line=>line.split('=')));
const project=process.env.INSTALLATION_COMPOSE_PROJECT;
if(!/^[a-z0-9][a-z0-9_-]*$/.test(project||'')||!/^\w{64}$/.test(configuration.INSTALLER_KEY))throw Error('Installer configuration missing');
const expected=Buffer.from(configuration.INSTALLER_KEY);
const compose=['compose','--project-name',project,'--project-directory','/release','-f','/release/compose.onboarding.yaml'];
const env={PATH:process.env.PATH,HOME:'/tmp',DOCKER_HOST:'unix:///var/run/docker.sock',...configuration};
for(const name of ['OIDC_ISSUER_URL','OIDC_CLIENT_ID','OIDC_CLIENT_SECRET']){
 if(process.env[name])env[name]=process.env[name];
}
const options={env};
const operations=new Map();

// Stream build output. A large pull must not fail because execFile filled its buffer.
function start(id,signal){
 return new Promise((resolve,reject)=>{
  const child=spawn('docker',[...compose,'up','-d','--no-recreate',id],{env,signal,stdio:['ignore','pipe','pipe']});
  let tail='';
  const read=chunk=>{tail=(tail+chunk).slice(-16384);};
  child.stdout.on('data',read);
  child.stderr.on('data',read);
  child.once('error',reject);
  child.once('close',code=>{
   if(code===0)return resolve();
   const retryable=/connection (?:reset|refused)|unexpected EOF|i\/o timeout|timed out|deadline exceeded|temporary failure|TLS handshake timeout|network is unreachable|no such host|service unavailable|bad gateway|gateway timeout|dependency failed to start|is unhealthy|cannot connect to the docker daemon/i.test(tail);
   reject(Object.assign(Error('Compose failed'),{retryable}));
  });
 });
}

function send(res,status,body){
 res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
 res.end(JSON.stringify(body));
}

function authenticated(req){
 const key=Buffer.from(req.headers['x-autopm-setup-key']||'');
 return key.length===expected.length&&timingSafeEqual(expected,key);
}

async function findService(id){
 const filters=['--filter','label=com.docker.compose.project='+project,'--filter','label=com.docker.compose.service='+id];
 const result=await exec('docker',['ps','-a','--no-trunc',...filters,'--format','{{.ID}}'],options);
 const ids=result.stdout.trim().split('\n').filter(Boolean);
 if(ids.length!==1||!/^[a-f0-9]{64}$/.test(ids[0]))return {health:'unavailable'};
 const inspection=await exec('docker',['inspect','--format','{{if and .State.Running .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}',ids[0]],options);
 return {health:inspection.stdout.trim()};
}

async function bootstrapCredentials(id){
 if(id==='degoog')return {login:'Settings password',password:configuration.DEGOOG_SETTINGS_PASSWORDS};
 if(id==='openproject')return {login:'admin',password:configuration.OPENPROJECT_ADMIN_PASSWORD};
 if(id==='outline')return {login:'operator@autopm.local',password:configuration.DEX_PASSWORD};
 throw Error('No bootstrap credential');
}
async function handle(req,res){
 if(!authenticated(req))return send(res,401,{error:'Installer authentication required.'});
 if(req.url==='/health'&&req.method==='GET'){
  // Rootless Docker 29 may fail /version while /info still reports the server.
  const {stdout}=await exec('docker',['info','--format','{{.ServerVersion}}'],options);
  if(!/^\d+\.\d+/.test(stdout.trim()))throw Error('Docker server unavailable');
  return send(res,200,{ready:true});
 }
 const credentialId=/^\/services\/(openproject|outline|degoog)\/bootstrap-credentials$/.exec(req.url)?.[1];
 if(credentialId&&req.method==='GET')return send(res,200,await bootstrapCredentials(credentialId));
 const id=/^\/services\/([a-z0-9-]{1,32})$/.exec(req.url)?.[1];
 if(!managed.has(id)||!['GET','POST'].includes(req.method)||req.headers['transfer-encoding']||
    (req.headers['content-length']||'0')!=='0')
  return send(res,403,{error:'This installer operation is not allowed.'});

 if(req.method==='GET')return send(res,200,await findService(id));

 let operation=operations.get(id);
 if(!operation){
  if(operations.size)return send(res,409,{error:'An installation operation is settling. Retry shortly.'});
  const controller=new AbortController();
  operation={controller,clients:0,done:start(id,controller.signal).finally(()=>operations.delete(id))};
  operations.set(id,operation);
 }
 operation.clients++;
 const release=()=>{
  if(--operation.clients===0&&operations.get(id)===operation)operation.controller.abort();
 };
 res.once('close',release);
 await operation.done;
 return send(res,200,{started:true});
}

http.createServer({requestTimeout:0,headersTimeout:0},(req,res)=>{
 handle(req,res).catch(error=>send(res,error.retryable?502:503,{error:'Docker did not confirm the requested operation.'}));
}).listen(8791,'0.0.0.0');

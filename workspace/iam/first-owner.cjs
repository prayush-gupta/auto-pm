'use strict';

const {randomUUID}=require('node:crypto');
const {transaction}=require('./transaction.cjs');
const {append}=require('./audit.cjs');
const {password,link}=require('./native.cjs');

const failure=(status,message)=>Object.assign(Error(message),{status});
const loopback=origin=>origin.protocol==='http:'&&origin.hostname==='127.0.0.1';

async function required(db){
 const {rows:[row]}=await db.query(`SELECT NOT (
  EXISTS (SELECT 1 FROM iam.installation_setup)
  OR EXISTS (SELECT 1 FROM iam.role_assignments WHERE role='administrator' AND scope='platform')
  OR EXISTS (SELECT 1 FROM pm_workspace.users WHERE identity_type='human' AND NOT protected_recovery)
 ) AS required`);
 return row.required;
}

function create({pool,origin}){
 const publicOrigin=new URL(origin);
 if(!loopback(publicOrigin))throw Error('First-owner setup requires a loopback installation listener');
 let active=0;
 let attempts=0;
 let resetAt=0;

 return async function handle(req,url,reply){
  if(!['/api/setup/status','/api/setup/owner'].includes(url.pathname))return false;
  if(req.headers.host!==publicOrigin.host||req.headers['sec-fetch-site']==='cross-site')
   throw failure(403,'Open the local Auto-PM installation to continue.');
  if(url.pathname==='/api/setup/status'&&req.method==='GET'){
   reply(200,{firstOwnerRequired:await required(pool)});
   return true;
  }
  if(url.pathname!=='/api/setup/owner'||req.method!=='POST')throw failure(405,'Unsupported setup method.');
  if(req.headers.origin!==origin||req.headers['content-type']?.split(';')[0]!=='application/json')
   throw failure(403,'Same-origin JSON required.');
  if(Date.now()>=resetAt){attempts=0;resetAt=Date.now()+60000;}
  if(active>=4||attempts>=20)throw failure(429,'Too many setup attempts. Retry shortly.');
  active++;
  attempts++;
  try{
   let raw='';
   for await(const chunk of req){
    raw+=chunk;
    if(Buffer.byteLength(raw)>8192)throw failure(413,'Setup request too large.');
   }
   let body;
   try{body=JSON.parse(raw);}catch{throw failure(400,'Invalid setup request.');}
   const workspaceName=body?.workspaceName===undefined?'Workspace':String(body.workspaceName??'').trim();
   if(!workspaceName||workspaceName.length>100)throw failure(400,'Use a workspace name of 1–100 characters.');
   const login=typeof body?.login==='string'?body.login.trim().toLowerCase():'';
   if(!/^[a-z0-9._@-]{2,80}$/.test(login)||typeof body?.requestKey!=='string'||
      !/^[a-zA-Z0-9._:-]{1,128}$/.test(body.requestKey))
    throw failure(400,'Enter a valid login and setup request key.');
   await transaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtext('autopm.first-owner'))");
    if(!await required(db))throw failure(409,'Auto-PM is initialized. Sign in with the account you created.');
    let credentials;
    try{credentials=await password(body.password);}catch(error){
     if(error.code==='IAM_VALIDATION')throw failure(400,error.message);
     throw error;
    }
    const owner=randomUUID();
    const {rows:workspaces}=await db.query('SELECT id FROM iam.workspaces LIMIT 2');
    if(workspaces.length>1)throw failure(409,'Multiple Workspaces already exist. Contact the installation administrator.');
    const workspace=workspaces[0]||(await db.query("INSERT INTO iam.workspaces(name) VALUES($1) RETURNING id",[workspaceName])).rows[0];
    if(workspaces.length&&body.workspaceName!==undefined)await db.query('UPDATE iam.workspaces SET name=$1 WHERE id=$2',[workspaceName,workspace.id]);
    await db.query(`INSERT INTO pm_workspace.users(login,role,salt,hash,enabled,identity_id,lifecycle)
     VALUES($1,'member',$2,$3,true,$4,'active')`,[login,credentials.salt,credentials.hash,owner]);
    await link(db,owner);
    await db.query(`INSERT INTO iam.role_assignments(user_id,role,scope,granted_by)
     VALUES($1,'administrator','platform',$1)`,[owner]);
    await db.query('INSERT INTO iam.installation_setup(first_owner_id,workspace_id) VALUES($1,$2)',[owner,workspace.id]);
    await append(db,{actorId:owner,workspaceId:workspace.id,operation:'installation.first_owner',decision:'succeeded',correlationId:randomUUID()});
   });
   reply(200,{created:true,signInRequired:true});
   return true;
  }finally{active--;}
 };
}

module.exports={create,loopback};

'use strict';
// Installation-wide configuration. Projects provision through runtime data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const [directory,origin='http://reports-shared:8088']=process.argv.slice(2);
if(!directory||/^[a-f0-9-]{36}$/i.test(directory))throw Error('Usage: node setup.cjs NEW_PRIVATE_DIRECTORY SHARED_ENGINE_ORIGIN; reporting is shared across projects');
const url=new URL(origin);
if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Invalid shared reporting origin');
fs.mkdirSync(directory,{recursive:true,mode:0o700});
const token=crypto.randomBytes(32).toString('hex'),tokenPath=path.resolve(directory,'bridge-token');
fs.writeFileSync(tokenPath,token,{flag:'wx',mode:0o600});
const env={REPORTING_SHARED:'1',REPORTING_SHARED_BRIDGE_TOKEN:token,REPORTING_TENANT_SECRET:crypto.randomBytes(48).toString('hex'),REPORTING_DB_ADMIN_PASSWORD:crypto.randomBytes(32).toString('hex'),REPORTING_DB_HOST:'reporting-database'};
fs.writeFileSync(path.join(directory,'service.env'),Object.entries(env).map(([k,v])=>k+'='+v).join('\n')+'\n',{flag:'wx',mode:0o600});
fs.writeFileSync(path.join(directory,'bindings.json'),JSON.stringify({shared:{origin:url.origin,tokenFile:'/run/reporting/bridge-token'}},null,2),{flag:'wx',mode:0o600});
console.log('Created shared reporting configuration in '+directory);

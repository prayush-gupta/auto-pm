'use strict';
const fs=require('node:fs'),path=require('node:path');
const catalog=require('./timeout-catalog.json');
// Waiting may be unlimited; ownership and authorization must still expire.
const safetyDefaults=require('./runtime-safety-defaults.json');
let overrides={},loaded=false,stamp,stampFile;
const policyFile=()=>process.env.AUTO_PM_TIMEOUT_POLICY_FILE||path.join(__dirname,'../.state/timeout-policy/values.json');
function refresh(){
 try{const file=policyFile(),stat=fs.statSync(file);if(file!==stampFile||stat.mtimeMs!==stamp){stampFile=file;overrides=normalize(JSON.parse(fs.readFileSync(file,'utf8')).values||{});stamp=stat.mtimeMs;loaded=true;}}catch(error){if(error.code!=='ENOENT')throw error;}
}
function normalize(values){
 if(!values||typeof values!=='object'||Array.isArray(values))throw Error('Timeout settings must be an object.');
 const known=new Set(catalog.map(f=>f.key)),next={};
 for(const [key,raw] of Object.entries(values)){
  if(!known.has(key))throw Error('Unknown timeout: '+key);
  if(raw===null||raw==='')continue;
  if(!Number.isSafeInteger(raw)||raw<=0||raw>(key==='workflow.execution'?2147483000:2147483647))throw Error('Timeouts must be blank or a positive supported duration in whole milliseconds.');
  if(key==='workflow.execution'&&raw%1000!==0)throw Error('Workflow execution duration must use whole seconds.');
  const cap={'opencode.inference':300000,'opencode.review':1800000,'opencode.assignment':3600000}[key];
  if(cap&&(raw>cap||raw%1000))throw Error('OpenCode needs whole seconds within the displayed maximum.');
  next[key]=raw;
 }
 return next;
}
function set(values){refresh();overrides=normalize(values||{});loaded=true;return {...overrides};}
function get(key){refresh();return overrides[key]??safetyDefaults[key]??null;}
function values(){refresh();return {...overrides};}
function value(key,_previous,disabled=0){return get(key)??disabled;}
function signal(key,_previous){const ms=get(key);return ms===null?new AbortController().signal:AbortSignal.timeout(Math.ceil(ms));}
function timer(key,callback,_previous,...args){
 const ms=get(key);
 if(ms!==null)return setTimeout(callback,ms,...args);
 const handle=setTimeout(()=>{},1);clearTimeout(handle);return handle;
}
function deadline(key,_previous,now=Date.now()){const ms=get(key);return ms===null?Infinity:now+ms;}
function seconds(key){const ms=get(key);return ms===null?null:ms/1000;}
function expired(key,at,now=Date.now()){return get(key)!==null&&at!==null&&at!==undefined&&now>=at;}
function expiry(key,now=Date.now()){const ms=get(key);return ms===null?null:now+ms;}
function serverOptions(){return {requestTimeout:value('network.request'),headersTimeout:value('network.headers'),keepAliveTimeout:value('network.keepAlive'),timeout:value('network.socket'),handshakeTimeout:value('network.handshake',undefined,-1)};}
function date(key,now=Date.now()){const at=expiry(key,now);return at===null?'infinity':new Date(at);}
function timestamp(value){return value==='infinity'||value===Infinity?Infinity:+new Date(value);}
function sqlExpiry(key,clock='clock_timestamp()'){
 if(!['clock_timestamp()','now()'].includes(clock))throw Error('Unsupported timeout clock');
 const ms=get(key);return ms===null?"'infinity'::timestamptz":'('+clock+' + '+ms+" * interval '1 millisecond')";
}
function database(db,stage){
 if(!['intelligence','structured','reporting'].includes(stage))throw Error('Unknown database timeout stage');
 return db.query("SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$2,true),set_config('idle_in_transaction_session_timeout',$3,true)",['statement','lock','idle'].map(kind=>String(value('database.'+stage+'.'+kind))));
}
function view(){return {values:values(),fields:catalog.map(field=>({...field,default:safetyDefaults[field.key]??null,requiredExpiry:Object.hasOwn(safetyDefaults,field.key)})),defaultDisabled:false};}
module.exports={catalog,normalize,set,get,values,value,signal,timer,deadline,seconds,expired,expiry,date,timestamp,sqlExpiry,database,serverOptions,view};

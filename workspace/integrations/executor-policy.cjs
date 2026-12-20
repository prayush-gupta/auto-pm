'use strict';
const {reject}=require('./tracking-docs/common.cjs');
const providers=['native','executor.opencode','executor.codex','executor.claude-code','executor.antigravity','executor.github-copilot'];
const strategies=['local','hybrid','hosted'];
function validate({provider='',model='',strategy=''}={}){
 if(provider!==''&&!providers.includes(provider)||strategy!==''&&!strategies.includes(strategy)||
    typeof model!=='string'||model!==''&&(!['executor.codex','executor.claude-code','executor.antigravity'].includes(provider)||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(model)))
  reject('EXECUTOR_SETTINGS','Choose a supported executor, strategy and model.');
 return {provider,model,strategy};
}
async function save(db,key,settings){
 const value=validate(settings);
 await db.query('INSERT INTO iam.executor_policy VALUES($1,$2) ON CONFLICT(scope) DO UPDATE SET settings=excluded.settings',[key,value]);
 return {saved:true};
}
async function read(db,{projectId,featureId}){
 const keys=['platform'];
 if(projectId)keys.push('project/'+projectId);
 if(featureId)keys.push('feature/'+projectId+'/'+featureId);
 const {rows}=await db.query('SELECT scope,settings FROM iam.executor_policy WHERE scope=ANY($1::text[])',[keys]);
 const layers=keys.map(key=>validate(rows.find(row=>row.scope===key)?.settings));
 const selected=layers.findLast(layer=>layer.provider);
 const restrictions=layers.map(layer=>layer.strategy).filter(value=>value&&value!=='hybrid');
 return {current:layers.at(-1),provider:selected?.provider||'native',model:selected?.model||'',
  strategy:new Set(restrictions).size>1?'blocked':restrictions[0]||'hybrid',providers};
}
function resolve(policy,connections,selection,develop){
 const explicit=selection?.connectionId;
 const verified=connections.filter(c=>c.status==='verified'&&c.providerId.startsWith('executor.'));
 const matches=verified.filter(c=>explicit?c.connectionId===explicit:c.providerId===policy.provider);
 const native=explicit==='native'||!explicit&&policy.provider==='native';
 if(!native&&matches.length!==1)reject('EXECUTOR_CONNECTION','Select one verified Feature executor explicitly.');
 const provider=native?'native':matches[0].providerId;
 if(provider==='executor.opencode'&&(selection?.mode==='hosted'||selection?.model?.startsWith?.('opencode/'))){
  const eligibility=freeHosted(selection);
  reject('EXECUTOR_HOSTED_DISABLED',eligibility.reason);
 }
 const local=provider==='executor.opencode'||native&&!develop?.key_id;
 if(policy.strategy==='blocked'||policy.strategy==='local'&&!local||policy.strategy==='hosted'&&local||
    provider==='executor.opencode'&&develop?.key_id)
  reject('EXECUTOR_STRATEGY','The selected executor conflicts with the execution strategy.');
 if(provider==='executor.opencode'&&selection?.model&&selection.model!==(typeof develop==='string'?develop:develop?.model))
  reject('EXECUTOR_MODEL','The selected local model differs from the approved development model.');
 const configured=provider===policy.provider?policy.model:'';
 const model=native||provider==='executor.opencode'?(typeof develop==='string'?develop:develop?.model)||'':
   validate({provider,model:selection?.model??configured}).model;
 if(!model&&['executor.codex','executor.claude-code'].includes(provider))
  reject('EXECUTOR_MODEL','Specify the managed CLI model before approval.');
 if(!native&&local&&!model)reject('EXECUTOR_MODEL','Select a local development model.');
 return {provider,connectionId:native?'native':matches[0].connectionId,model,strategy:policy.strategy};
}
// Only consume an explicit CLI inventory snapshot. No network, billing or fallback.
function freeHosted({model,externalAuthorized,inventory,status}={}){
 const catalog=['deepseek-v4.1-flash-free','hy4-flash-free','mimo-v2.6-flash-free'].map(id=>'opencode/'+id);
 const listed=catalog.includes(model)&&Array.isArray(inventory)&&inventory.includes(model);
 const reason=status===429?'Free usage limit reached. Stop without fallback.':
  !listed?'Free model unavailable or unverified.':
  externalAuthorized!==true?'Explicit external transmission approval required.':
  'Unattended hosted execution disabled pending written OpenCode permission.';
 return {catalog,listed,enabled:false,reason,privacy:'Third-party retention may apply. Review https://opencode.ai/docs/console/models/#privacy'};
}
module.exports={read,save,resolve,validate,freeHosted};

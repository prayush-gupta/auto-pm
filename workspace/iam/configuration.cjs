'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
// Immutable execution IDs and explicit native mappings only; never email adoption
// or caller-supplied native IDs. The manifest is a protected operator input.
function bindings(env,{pool,ownershipPool}={}){
 if(!env.IAM_APPLICATION_BINDINGS_FILE)return {};
 const data=JSON.parse(fs.readFileSync(env.IAM_APPLICATION_BINDINGS_FILE,'utf8'));
 if(!data||Array.isArray(data)||data.version!==1||Object.keys(data).some(k=>!['version','runner','scheduler','native'].includes(k)))throw Error('Invalid application binding manifest');
 const entries=data.runner||[];
 if(!Array.isArray(entries)||!Array.isArray(data.scheduler||[])||!Array.isArray(data.native||[]))throw Error('Invalid application binding lists');
 const seen=new Set(),models=new Map();
 for(const b of entries){
  const work=b.integration?.work;
  const validWork=work?b.nativeProjectId===b.projectId&&
   b.workPackageId===require('../integrations/work-identity.cjs').workIdentity(b.projectId,work.connectionId,work.externalId):
   /^[1-9][0-9]*$/.test(String(b.nativeProjectId))&&/^[1-9][0-9]*$/.test(String(b.workPackageId));
  if(!b.executionId||!b.projectId||!b.resourceId||!b.serviceId||!b.userId||!Number.isFinite(Date.parse(b.expiresAt))||! /^[a-f0-9]{64}$/.test(b.requestHash)||!validWork||!Array.isArray(b.repositoryIds)||!b.repositoryIds.length||b.repositoryIds.some(v=>typeof v!=='string'||!v))throw Error('Incomplete qualified Runner binding');
  if(b.integration&&(!require('../integrations/core/manager.cjs').UUID.test(b.integration.attemptId??'')||
   !['opencode','codex','claude','antigravity'].includes(b.integration.executor)||
   !/^[a-f0-9]{64}$/.test(b.integration.briefHash??'')||
   (b.integration.headSha!==undefined&&!/^[a-f0-9]{40}$/.test(b.integration.headSha))))
   throw Error('Incomplete signed Integration Manager attempt binding');
  if(b.key_id){if(!pool||typeof b.model!=='string'||!b.model||b.model.length>512||! /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(b.key_id)||!['develop','remediate','qa_stage_one'].includes(b.agent)||! /^[1-9][0-9]*$/.test(String(b.configurationRevision)))throw Error('Qualified project-key Runner binding required');}
  else if(b.model){if(typeof b.model!=='string'||! /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(b.model)||env.IAM_RUNNER_LOCAL_OLLAMA!=='1')throw Error('Qualified local Runner model required');const origin=env.IAM_RUNNER_OLLAMA_ORIGIN||env.OLLAMA_URL||'http://host.docker.internal:11434';if(!['host.docker.internal','ollama','127.0.0.1'].includes(new URL(origin).hostname))throw Error('Qualified native model origin required');if(!models.has(b.model))models.set(b.model,require('./ollama.cjs').createOllama({baseUrl:origin,chatModel:b.model,embeddingModel:env.EMBED_MODEL||'nomic-embed-text:latest',qualifiedLocalEngine:true,timeoutMs:1500}));}
  const key=b.executionId+':'+b.resourceId;if(seen.has(key))throw Error('Duplicate Runner binding');seen.add(key);
 }
 const resolveBinding=entries.length?async({claims,resource})=>{
  const maximumAge=require('../timeout-policy.cjs').get('security.binding');
  const current=maximumAge===null||Date.now()-fs.statSync(env.IAM_APPLICATION_BINDINGS_FILE).mtimeMs<maximumAge;
  const matches=entries.filter(b=>current&&Date.parse(b.expiresAt)>Date.now()&&b.executionId===claims.executionId&&b.projectId===claims.projectId&&b.resourceId===resource.id&&b.userId===claims.userId&&b.serviceId===claims.serviceId);
  if(matches.length!==1)throw Error('Current qualified Runner binding required');
  const b=matches[0];let modelBinding;
  if(ownershipPool&&!b.integration?.work){
   await require('../project-hierarchy.cjs').assertRunnerOwnership(ownershipPool,claims.projectId,b.nativeProjectId,b.repositoryIds);
   const {rows:[owner]}=await ownershipPool.query(`SELECT parent_project_id IS NULL OR
    iam.runner_package_owned(id,$2,$3) AS verified FROM pm_workspace.features WHERE id=$1`,
    [claims.projectId,b.nativeProjectId,b.workPackageId]);
   if(!owner?.verified)throw Error('Runner work package ownership denied');
  }
  if(b.key_id){
   modelBinding=await require('../model-bindings.cjs').resolve(pool,require('../runtime.cjs').current(),claims.projectId,b.agent,{model:b.model});
   if(modelBinding.provider!=='openai_compatible'||modelBinding.key_id!==b.key_id||modelBinding.model!==b.model||modelBinding.configuration_revision!==String(b.configurationRevision))throw Error('Qualified project-key Runner configuration changed');
   modelBinding={...modelBinding,remote:true};
  }else modelBinding=b.model?await models.get(b.model).modelProof():null;
  let integration;
  if(b.integration&&ownershipPool){
   const {rows:[feature]}=await ownershipPool.query('SELECT parent_project_id FROM pm_workspace.features WHERE id=$1',[claims.projectId]);
   if(!feature?.parent_project_id)throw Error('Integration attempt requires an owned parent Project');
   const {attemptId,executor,briefHash,headSha,work}=b.integration;
   const {rows:[reservation]}=await ownershipPool.query(`SELECT o.request_key,o.connection_id,f.content
    FROM iam.integration_operations o JOIN pm_workspace.features f ON f.id=o.feature_id
    WHERE o.id=$1 AND o.feature_id=$2 AND o.project_id=$3`,[attemptId,claims.projectId,feature.parent_project_id]);
   if(reservation){
    const intent=reservation.content?.jobs?.[reservation.request_key];
    const approval=reservation.content?.approvals?.[intent?.gate1];
    if(intent?.integration?.connectionId!==reservation.connection_id||approval?.status!=='approved')
     throw Error('Integration execution approval is no longer current');
   }
   if(work){
    const {rows:[owner]}=await ownershipPool.query(`SELECT r.id AS work_found,
     ARRAY(SELECT repository_id FROM pm_workspace.project_repositories WHERE project=r.project_id) AS repositories
     FROM (SELECT o.project_id,o.feature_id AS id FROM iam.integration_work o
     JOIN pm_workspace.features f ON f.id=o.feature_id AND f.parent_project_id=o.project_id
     JOIN pm_workspace.projects p ON p.id=o.project_id AND p.workspace_id=f.workspace_id
     WHERE o.feature_id=$1 AND o.connection_id=$2 AND o.external_id=$3 AND p.archived_at IS NULL
      AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb) r`,[claims.projectId,work.connectionId,work.externalId]);
    if(!owner||b.repositoryIds.some(id=>!owner.repositories.includes(id)))throw Error('Qualified work or repository ownership changed');
   }
   integration={attemptId,executor,briefHash,headSha,work,parentProjectId:feature.parent_project_id};
  }
  return {requestHash:b.requestHash,projectId:b.nativeProjectId,workPackageId:b.workPackageId,repositoryIds:b.repositoryIds,
   ...(integration?{integration}:{}),...(modelBinding?{modelBinding}:{})};
 }:undefined;
 const scheduler=data.scheduler||[];
 for(const s of scheduler)if(!s.credentialRef||!s.serviceId||!s.credentialFile)throw Error('Invalid scheduler credential binding');
 const verifyCredential=scheduler.length?async(ref,provided,serviceId)=>{
  const matches=scheduler.filter(s=>s.credentialRef===ref&&s.serviceId===serviceId);if(matches.length!==1)return false;
  const expected=fs.readFileSync(matches[0].credentialFile,'utf8').trim();if(expected.length<24)return false;
  const digest=value=>crypto.createHash('sha256').update(value).digest();return crypto.timingSafeEqual(digest(provided),digest(expected));
 }:undefined;
 const adapters={};
 for(const native of data.native||[]){
  if(!['openproject','outline'].includes(native.system)||adapters[native.system]||(!native.accountManagement&&(!native.bindings||typeof native.bindings!=='object'||Array.isArray(native.bindings))))throw Error('Invalid native adapter binding');
  const common={baseUrl:native.baseUrl,apiToken:fs.readFileSync(native.credentialFile,'utf8').trim(),resolveBinding:async id=>Object.hasOwn(native.bindings||{},id)?native.bindings[id]:null,
   // The administrator correction path performs current independent authorization
   // before calling the bounded adapter. No periodic correction is enabled here.
   authorizeMutation:async()=>true};
  adapters[native.system]=native.bindings?native.system==='openproject'?require('./openproject.cjs').createMembershipAdapter(common):require('./outline.cjs').createAccountAdapter({...common,qualifiedVersion:native.qualifiedVersion}):{};
  if(native.accountManagement)adapters[native.system].accounts=require('./native-accounts.cjs').createAccountManager({system:native.system,...common,accountManagement:native.accountManagement});
 }
 return {resolveBinding,verifyCredential,adapters};
}
module.exports={bindings};

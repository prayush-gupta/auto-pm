'use strict';
const {text,cosine,citationUrl}=require('./contracts.cjs'),connectors=require('./connectors.cjs');
// Register as content.view in the existing signed execution tool dispatcher.
// The dispatcher verifies token audience, execution, project and resource before
// this function runs; it never accepts a session/identity from agent input.
function createAgentRetrieval({bindings,embed,modelIdentity,authorityPool,controlRoles}){
 return async context=>{
  if(context.operation!=='content.view'||context.resource.kind!=='knowledge_collection')throw Error('Agent knowledge resource denied');
  const input=context.input;if(!input||Object.keys(input).some(k=>!['query','limit'].includes(k)))throw Error('Invalid agent query');
  const query=text(input.query),limit=input.limit??10;if(!Number.isInteger(limit)||limit<1||limit>30)throw Error('Invalid agent result budget');
  return require('../iam/content.cjs').asContent(context,async db=>{
   const sources=(await db.query("SELECT id,kind,binding,external_id FROM rag.sources WHERE collection_id=$1 AND state='active'",[context.resource.id])).rows;
   if(!sources.length)return [];
   const check=async()=>{if(!(await db.query('SELECT iam.knowledge_access($1,false) AS ok',[context.resource.id])).rows[0]?.ok)throw Error('Agent authority revoked');};
   const vector=embed?await embed(query,{check,expectedIdentity:modelIdentity}):null;
   const rows=require('./pages.cjs').candidates((sql,params)=>db.query(sql,params),`SELECT r.*,c.id AS chunk_id,c.content,c.embedding,c.model_identity,ts_rank_cd(c.search,plainto_tsquery('simple',$2)) AS keyword_score FROM rag.records r JOIN rag.chunks c ON c.source_id=r.source_id AND c.record_id=r.id AND c.version=r.version WHERE r.source_id=ANY($1::uuid[]) AND r.is_current AND NOT r.deleted `,[sources.map(s=>s.id),query]);
   const results=[];for await(const r of rows){const s=sources.find(s=>s.id===r.source_id),b=connectors.binding(bindings(),s.binding);if(!await require('./native-identity.cjs').verify({pool:authorityPool,binding:b,source:s,actorId:context.claims.userId})||!await connectors.canRead(b,s,r.metadata?.aclKey||r.id,context.claims.userId,r.metadata))continue;
    const score=Number(r.keyword_score)+(r.content.toLowerCase().includes(query.toLowerCase())?1:0)+(vector&&vector.modelIdentity===r.model_identity?Math.max(0,cosine(vector.embedding,r.embedding)):0);
    if(score>0)results.push({id:r.id,title:r.title,source:s.kind,projectId:context.claims.projectId,excerpt:r.content.slice(0,2000),url:citationUrl({...b,kind:s.kind},r.url),updatedAt:r.updated_at,score});
   }await check();return results.sort((a,b)=>b.score-a.score).slice(0,limit);
  },{controlRoles});
 };
}
module.exports={createAgentRetrieval};
function createAgentIndexing({controlRoles}){
 return async context=>{
  if(context.operation!=='documents.edit'||context.resource.kind!=='knowledge_collection'||!context.input||Object.keys(context.input).some(k=>k!=='sourceId'))throw Error('Scoped indexing request required');
  const sourceId=require('./contracts.cjs').uuid(context.input.sourceId);
  return require('../iam/content.cjs').asContent(context,async db=>{
   const source=(await db.query("SELECT id FROM rag.sources WHERE id=$1 AND collection_id=$2 AND state='active'",[sourceId,context.resource.id])).rows[0];if(!source)throw Error('Source denied');
   const {claims,resource}=context;
   return (await db.query(`INSERT INTO rag.jobs(source_id,actor_id,session_id,project_id,workspace_id,authority) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(source_id) WHERE state IN ('queued','running','retry') DO UPDATE SET authority=CASE WHEN rag.jobs.actor_id=excluded.actor_id AND rag.jobs.authority IS NOT NULL THEN excluded.authority ELSE rag.jobs.authority END RETURNING id,state`,[source.id,claims.userId,context.execution.sessionId||null,claims.projectId,claims.workspaceId,JSON.stringify({claims,resource})])).rows[0];
  },{controlRoles});
 };
}
module.exports.createAgentIndexing=createAgentIndexing;
function createAgentHealth({controlRoles}={}){
 return async context=>{
  if(context.operation!=='execution.summary'||context.resource.kind!=='knowledge_collection'||context.input&&Object.keys(context.input).length)throw Error('Scoped index monitoring request required');
  return require('../iam/content.cjs').asContent(context,async db=>{
   const sources=(await db.query('SELECT id,kind,state,last_success,next_sync,last_error FROM rag.sources WHERE collection_id=$1',[context.resource.id])).rows;
   const jobs=(await db.query('SELECT state,count(*)::int AS count FROM rag.jobs WHERE source_id=ANY($1::uuid[]) GROUP BY state',[sources.map(s=>s.id)])).rows;
   return {sources,jobs,contentIncluded:false};
  },{controlRoles});
 };
}
module.exports.createAgentHealth=createAgentHealth;

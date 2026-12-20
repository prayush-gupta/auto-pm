'use strict';
const {authorized}=require('./transaction.cjs');
const {ragNamespace}=require('./gateway.cjs');
function vector(value){if(!Array.isArray(value)||!value.length||value.length>4096||value.some(v=>!Number.isFinite(v))||Math.hypot(...value)===0)throw Error('Invalid embedding');return value;}
function similarity(a,b){vector(a);vector(b);if(a.length!==b.length)throw Error('Embedding dimension mismatch');return a.reduce((sum,v,i)=>sum+v*b[i],0)/(Math.hypot(...a)*Math.hypot(...b));}
function object(input,fields){if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!fields.includes(k)))throw Error('Invalid knowledge input');}
function text(value,max){if(typeof value!=='string'||!value||value.length>max)throw Error('Invalid knowledge text');return value;}
// Separate content runtime identities enforce RLS even if a future handler omits
// a WHERE clause. The control identity never reads document bodies here.
function createKnowledge({contentPool,embed,modelIdentity,controlRoles=['iam_provisioner']}){
 if(typeof embed!=='function'||typeof modelIdentity!=='string'||!modelIdentity)throw Error('Scoped knowledge dependencies required');
 const content=(context,run)=>require('./content.cjs').asContent(context,run,{controlRoles});
 function scoped(context){
  ragNamespace(context.claims,context.input?.namespace);
  if(context.resource.kind!=='knowledge_collection')throw Error('Authoritative knowledge collection required');
 }
 const handlers={
  async memory(context){
   object(context.input,['id','content']);
   const operation=context.input.content===undefined?'execution.output':'execution.functional.start';
   if(context.operation!==operation)throw Error('Memory action denied');
   const id=text(context.input.id,200);
   return content({...context,operation:context.input.content===undefined?'execution.output':'execution.functional.start'},async db=>{
    if(context.input.content===undefined)return (await db.query('SELECT content FROM iam.execution_memory WHERE execution_id=$1 AND id=$2',[context.claims.executionId,id])).rows[0]?.content??null;
    if(JSON.stringify(context.input.content).length>65536)throw Error('Memory budget exceeded');
    await db.query(`INSERT INTO iam.execution_memory(execution_id,user_id,service_id,project_id,id,content) VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT(execution_id,id) DO UPDATE SET content=excluded.content`,[context.claims.executionId,context.claims.userId,context.claims.serviceId,context.claims.projectId,id,JSON.stringify(context.input.content)]);
    return {id};
   });
  },
  async retrieve(context){
   if(context.operation!=='content.view')throw Error('Retrieval action denied');
   scoped(context);object(context.input,['query','limit','namespace']);
   const query=text(context.input.query,4000),limit=context.input.limit??10;
   if(!Number.isInteger(limit)||limit<1||limit>50)throw Error('Invalid retrieval limit');
   return content({...context,operation:'content.view'},async db=>{
    // Authorize collection before sending any query to the embedding engine.
    const collection=(await db.query('SELECT id FROM iam.knowledge_collections WHERE id=$1',[context.resource.id])).rows[0];
    if(!collection)throw Error('Knowledge collection denied');
    const embedding=vector(await embed(query,{namespace:ragNamespace(context.claims),modelIdentity}));
    const rows=(await db.query(`SELECT id,revision,content,embedding FROM iam.knowledge_documents
     WHERE collection_id=$1 AND model_identity=$2 ORDER BY id LIMIT 1000`,[collection.id,modelIdentity])).rows;
    return rows.map(row=>({id:row.id,revision:row.revision,content:row.content,score:similarity(embedding,row.embedding)})).sort((a,b)=>b.score-a.score).slice(0,limit);
   });
  },
  async ingest(context){
   if(context.operation!=='documents.edit')throw Error('Ingestion action denied');
   scoped(context);object(context.input,['id','revision','content','namespace']);
   const id=text(context.input.id,200),revision=text(context.input.revision,200),body=text(context.input.content,65536);
   return content({...context,operation:'documents.edit'},async db=>{
    if(!(await db.query('SELECT iam.knowledge_access($1,true) AS allowed',[context.resource.id])).rows[0]?.allowed)throw Error('Knowledge ingestion denied');
    const embedding=vector(await embed(body,{namespace:ragNamespace(context.claims),modelIdentity}));
    const row=(await db.query(`INSERT INTO iam.knowledge_documents(collection_id,id,revision,content,embedding,model_identity)
     VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(collection_id,id) DO UPDATE SET revision=excluded.revision,content=excluded.content,embedding=excluded.embedding,model_identity=excluded.model_identity RETURNING id,revision`,
     [context.resource.id,id,revision,body,JSON.stringify(embedding),modelIdentity])).rows[0];
    return row;
   });
  }
 };
 // Enterprise search enumerates authorized project IDs only and executes scoped
 // retrieval separately for each. No unfiltered content is fetched then hidden.
 async function enterpriseSearch(pool,context,{query,refreshProvider}){
  const memberships=await authorized(pool,context,{operation:'content.view',scope:context.scope},async db=>(await db.query(`SELECT DISTINCT p.id,p.workspace_id FROM pm_workspace.features p JOIN iam.role_assignments a
   ON a.workspace_id=p.workspace_id AND (a.project_id=p.id OR a.scope='workspace') WHERE a.user_id=$1 AND a.revoked_at IS NULL AND a.role IN ('project_manager','contributor','approver','viewer')`,[context.actorId])).rows,{refreshProvider});
  const results=[];
  for(const project of memberships){
   const scope={projectId:project.id,workspaceId:project.workspace_id};
   const rows=await authorized(contentPool,context,{operation:'content.view',scope},async db=>(await db.query(`SELECT d.id,d.revision,d.content,c.id AS collection_id
    FROM iam.knowledge_documents d JOIN iam.knowledge_collections c ON c.id=d.collection_id
    WHERE d.content ILIKE $1 ORDER BY c.id,d.id LIMIT 50`,['%'+text(query,4000).replace(/[\\%_]/g,'\\$&')+'%'])).rows,{refreshProvider});
   results.push(...rows.map(row=>({...row,projectId:project.id,workspaceId:project.workspace_id})));
  }
  return results;
 }
 return {...handlers,enterpriseSearch};
}
module.exports={createKnowledge,vector,similarity};

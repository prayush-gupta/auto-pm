'use strict';

const {records,filePrefix,storage} = require('./source-intake.cjs');
const {containsCredential}=require('./guidance-reference.cjs');
const checkpoints = require('./grooming-checkpoints.cjs');

function currentFiles(sources) {
 return new Map(sources.filter(source=>source.context&&source.file&&!source.retiredAt)
  .flatMap(source=>[[source.file,source],[source.file+'.txt',source]]));
}

function inspectUrl(featureId,source,hash=source.hash) {
 return '/api/folder-rag/source-open?projectId='+encodeURIComponent(source.projectOwner||featureId)+
  (source.projectOwner?'&scope=project':'')+'&sourceId='+encodeURIComponent(source.id)+'&revision='+encodeURIComponent(hash);
}

function scopedHits(hits, sources, featureId) {
 const files=currentFiles(sources);
 return hits.flatMap(hit=>{
  if(!hit.file?.startsWith(filePrefix))return [hit];
  const source=files.get(hit.file);
  return source?[{...hit,title:source.name,url:inspectUrl(featureId,source)}]:[];
 });
}

async function visibleRecords(db,featureId,parentId,projectDb=db) {
 if(parentId===undefined){
  const {rows:[feature]}=await projectDb.query(`SELECT f.parent_project_id FROM pm_workspace.features f
   LEFT JOIN pm_workspace.projects p ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
   WHERE f.id=$1 AND f.content->'archived' IS DISTINCT FROM 'true'::jsonb
    AND (f.parent_project_id IS NULL OR (p.id IS NOT NULL AND p.archived_at IS NULL))`,[featureId]);
  if(!feature)return [];
  parentId=feature.parent_project_id;
 }
 const own=await records(db,featureId);
 const shared=parentId?await records(projectDb,parentId):[];
 return [...own,...shared].map(source=>({...source,owner:storage({id:source.projectOwner||featureId},source).id}));
}

async function available(db,featureId,projectDb) {
 return (await visibleRecords(db,featureId,undefined,projectDb)).filter(source=>source.indexed&&source.file);
}

function forFeature(db,featureId,{bridge=require('./folder-rag-http.cjs').bridge,cache=checkpoints.create(),projectDb}={}) {
 const retrieve=async ({subject,description})=>{
  const sources=await available(db,featureId,projectDb);
  if(!sources.length)return [];
  const query=(subject+'\n'+description).slice(0,4000);
  const revisionSet=sources.map(({id,file,owner,hash,revision,name})=>[id,file,owner,hash,revision,name]);
  const checkpoint=checkpoints.key('source-intake-context',[featureId,query,revisionSet]);
  const saved=await cache.get(checkpoint);
  if(saved)return saved.filter(hit=>!containsCredential(hit.excerpt)&&!containsCredential(hit.title));
  const files=currentFiles(sources);
  const response=await bridge('/scoped/search',{query,projectIds:[...new Set(sources.map(s=>s.owner))]});
  const snippets=[];
  for(const hit of response.results||[]){
   const source=files.get(hit.file);
   if(hit.projectId!==source?.owner||!source||!hit.excerpt||containsCredential(hit.excerpt)||containsCredential(source.name)||snippets.some(row=>row.hash===source.hash))continue;
   snippets.push({kind:'retained_source',sourceId:source.id,title:source.name,hash:source.hash,revision:source.revision,
    url:inspectUrl(source.owner,source),excerpt:hit.excerpt.slice(0,1200),truncated:false});
   if(snippets.length===4)break;
  }
  const active=new Set((await available(db,featureId,projectDb)).map(s=>JSON.stringify([s.id,s.file,s.hash,s.revision])));
  const current=snippets.filter(hit=>{
   const s=sources.find(s=>s.id===hit.sourceId);
   return active.has(JSON.stringify([s.id,s.file,s.hash,s.revision]));
  });
  if(current.length===snippets.length&&!response.unindexedProjects?.length)await cache.put(checkpoint,snippets);
  return current;
 };
 retrieve.assertActive=async passages=>{
  const referenced=passages.filter(s=>s.kind==='retained_source').map(s=>s.sourceId||
   new URL(s.url,'http://localhost').searchParams.get('sourceId'));
  if(!referenced.length)return;
  const active=new Set((await visibleRecords(db,featureId,undefined,projectDb)).map(s=>s.id));
  if(referenced.some(id=>!active.has(id)))throw Object.assign(Error('A retained source is retired or unavailable. Recollect the story evidence.'),{status:409});
 };
 return retrieve;
}

module.exports={scopedHits,forFeature,available,visibleRecords,filePrefix};

'use strict';
function createCandidates({budget=512}={}){
 if(!Number.isInteger(budget)||budget<50||budget>2000)throw Error('Invalid vector candidate budget');
 async function* candidates({query,sql,values,embedded,mode}){
  if(!Array.isArray(embedded.embedding)||embedded.embedding.length!==768||embedded.embedding.some(v=>!Number.isFinite(v))||!embedded.modelIdentity)throw Error('Qualified 768-dimensional vector model required');
  const n=values.length;
  const available=(await query("SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector' AND extversion='0.8.7') AND EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='rag.chunks'::regclass AND attname='embedding_vector' AND NOT attisdropped) AND EXISTS(SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('rag.rag_chunk_ann_768') AND indisvalid) AS ready",[])).rows[0]?.ready;
  if(!available)throw Error('Qualified vector index unavailable');
  // Each call uses the caller's short current-authority transaction and RLS.
  // Iterative scanning compensates for project/record filters in ANN retrieval.
  const nearest=await query(`${sql} AND c.model_identity=$${n+2} AND public.vector_dims(c.embedding_vector)=768
   ORDER BY c.embedding_vector::public.vector(768) OPERATOR(public.<=>) $${n+1}::public.vector(768) LIMIT $${n+3}`,[...values,JSON.stringify(embedded.embedding),embedded.modelIdentity,budget],{ann:true});
  const rows=[...nearest.rows];
  if(mode==='hybrid')rows.push(...(await query(`${sql} AND (c.search @@ plainto_tsquery('simple',$1) OR r.title ILIKE $9 OR r.id=$1 OR r.metadata->>'path'=$1 OR r.metadata->'symbols' ? $1 OR c.content ILIKE $9) ORDER BY keyword_score DESC LIMIT $${n+1}`,[...values,budget])).rows);
  const seen=new Set();for(const row of rows){const key=[row.source_id,row.id,row.version,row.chunk_id].join(':');if(seen.has(key))continue;seen.add(key);yield row;}
 }
 return candidates;
}
module.exports={createCandidates};

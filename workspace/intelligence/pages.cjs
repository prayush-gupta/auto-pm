'use strict';
// Keyset paging examines every RLS-visible candidate without retaining all
// vectors in memory or selecting candidates by recency before semantic ranking.
async function* candidates(query,sql,values,{pageSize=256}={}){
 let after=null;
 for(;;){
  const n=values.length;
  const rows=(await query(`SELECT * FROM (${sql}) candidate
   WHERE ($${n+1}::text[] IS NULL OR (source_id::text,id,version,chunk_id) > ($${n+1}[1],$${n+1}[2],$${n+1}[3],$${n+1}[4]))
   ORDER BY source_id::text,id,version,chunk_id LIMIT $${n+2}`,[...values,after,pageSize])).rows;
  for(const row of rows)yield row;
  if(rows.length<pageSize)return;
  const last=rows.at(-1);after=[last.source_id,last.id,last.version,last.chunk_id];
 }
}
module.exports={candidates};

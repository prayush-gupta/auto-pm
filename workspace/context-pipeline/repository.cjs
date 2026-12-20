'use strict';
const {hash}=require('./page.cjs');
function create(pool,project){
 const get=async id=>(await pool.query('SELECT payload FROM pm_context.versions WHERE project=$1 AND id=$2',[project,id])).rows[0]?.payload;
 return {
 get,
 async put(kind,owner,data,dependencies=[]){
  const {id:priorId,...content}=data;
  const payload={...content,kind,owner,dependencies:[...new Set(dependencies)].sort()},id=hash(payload);
  // Version + edges commit atomically, including concurrent identical writers.
  const db=await pool.connect();try{await db.query('BEGIN');await db.query('INSERT INTO pm_context.versions(project,id,kind,owner,payload) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[project,id,kind,owner,payload]);for(const dependency of payload.dependencies)await db.query('INSERT INTO pm_context.edges(project,dependent,dependency) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[project,id,dependency]);await db.query('COMMIT');}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}return {id,...payload};
 },
 async head(key){const r=(await pool.query('SELECT version,stale FROM pm_context.heads WHERE project=$1 AND key=$2',[project,key])).rows[0];return r?{...await get(r.version),id:r.version,stale:r.stale}:null;},
 async set(key,version){
  const db=await pool.connect();try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[project+':context-heads']);
   const old=(await db.query('SELECT version FROM pm_context.heads WHERE project=$1 AND key=$2',[project,key])).rows[0]?.version;
   if(old&&old!==version)await db.query(`WITH RECURSIVE affected(id) AS (SELECT $2::text UNION SELECT e.dependent FROM pm_context.edges e JOIN affected a ON e.dependency=a.id WHERE e.project=$1) UPDATE pm_context.heads SET stale=true WHERE project=$1 AND version IN (SELECT id FROM affected)`,[project,old]);
   await db.query('INSERT INTO pm_context.heads(project,key,version) VALUES($1,$2,$3) ON CONFLICT(project,key) DO UPDATE SET version=excluded.version,stale=false',[project,key,version]);// A dependency replaced during synthesis must not be revived by a late writer.
   await db.query(`UPDATE pm_context.heads h SET stale=true WHERE h.project=$1 AND h.key=$2 AND EXISTS (SELECT 1 FROM pm_context.edges e JOIN pm_context.versions v ON v.project=e.project AND v.id=e.dependency WHERE e.project=h.project AND e.dependent=h.version AND (EXISTS (SELECT 1 FROM pm_context.heads d WHERE d.project=e.project AND d.version=e.dependency AND d.stale) OR EXISTS (SELECT 1 FROM pm_context.heads d JOIN pm_context.versions current ON current.project=d.project AND current.id=d.version WHERE d.project=e.project AND d.key=v.kind||':'||v.owner AND current.kind=v.kind AND current.owner=v.owner AND d.version<>e.dependency)))`,[project,key]);
   await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 },
 async invalidate(id){await pool.query(`WITH RECURSIVE affected(id) AS (SELECT $2::text UNION SELECT e.dependent FROM pm_context.edges e JOIN affected a ON e.dependency=a.id WHERE e.project=$1) UPDATE pm_context.heads SET stale=true WHERE project=$1 AND version IN (SELECT id FROM affected)`,[project,id]);},
 async list(){return (await pool.query('SELECT h.key,h.version,h.stale,v.payload FROM pm_context.heads h JOIN pm_context.versions v ON v.project=h.project AND v.id=h.version WHERE h.project=$1 ORDER BY h.key',[project])).rows;},
 async queue(){await pool.query('INSERT INTO pm_context.refresh_queue(project,key) SELECT project,key FROM pm_context.heads WHERE project=$1 AND stale AND (key LIKE \'epic:%\' OR key LIKE \'story:%\' OR key LIKE \'review:%\') ON CONFLICT DO NOTHING',[project]);}
 };
}
module.exports={create};

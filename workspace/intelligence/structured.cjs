'use strict';
const {redact}=require('./contracts.cjs');
function identifier(v){if(typeof v!=='string'||! /^[A-Za-z_][A-Za-z0-9_]*$/.test(v))throw Error('Allowlisted database identifier required');return '"'+v+'"';}
async function retrieve({binding,projectId,viewName,filters={},count=false}){
 const view=binding.approvedViews?.[viewName];if(!view||!binding.databaseUrlEnv||!process.env[binding.databaseUrlEnv])throw Error('Approved read-only view unavailable');
 if(!Array.isArray(view.columns)||!view.columns.length||view.columns.some(c=>/password|secret|token|credential|api_key/i.test(c)))throw Error('Sensitive database columns prohibited');
 if(!filters||typeof filters!=='object'||Array.isArray(filters)||Object.keys(filters).some(k=>!view.filterColumns?.includes(k)))throw Error('Only approved structured filters are accepted');
 const params=[binding.projectValue||projectId],where=[identifier(view.projectColumn)+'=$1'];
 for(const [key,value] of Object.entries(filters)){if(!['string','number','boolean'].includes(typeof value)||String(value).length>1000)throw Error('Invalid structured parameter');params.push(value);where.push(identifier(key)+'=$'+params.length);}
 const {Pool}=require('pg'),pool=new Pool({connectionString:process.env[binding.databaseUrlEnv],max:1,connectionTimeoutMillis:require("./../timeout-policy.cjs").value("workspace.intelligence.structured.connectionTimeoutMillis.1",5000)}),db=await pool.connect();
 try{
  await db.query('BEGIN READ ONLY');await require('../timeout-policy.cjs').database(db,'structured');
  const role=(await db.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];if(role.rolsuper||role.rolbypassrls)throw Error('Restricted read-only database role required');
  const projection=count?'count(*)::int AS count':view.columns.map(identifier).join(','),limit=Math.min(100,view.limit||50);
  const rows=(await db.query('SELECT '+projection+' FROM '+identifier(view.schema)+'.'+identifier(view.name)+' WHERE '+where.join(' AND ')+(count?'':' LIMIT '+limit),params)).rows;
  await db.query('COMMIT');return rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,typeof v==='string'?redact(v):v])));
 }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}finally{db.release();await pool.end();}
}
module.exports={retrieve,identifier};
async function describe(binding){
 if(!Array.isArray(binding.schemas)||!binding.schemas.length)throw Error('Schema allowlist required');binding.schemas.forEach(identifier);
 const url=process.env[binding.databaseUrlEnv];if(!url)throw Error('Read-only database credential unavailable');
 const {Pool}=require('pg'),pool=new Pool({connectionString:url,max:1,connectionTimeoutMillis:require("./../timeout-policy.cjs").value("workspace.intelligence.structured.connectionTimeoutMillis.2",5000)}),db=await pool.connect();
 try{await db.query('BEGIN READ ONLY');await require('../timeout-policy.cjs').database(db,'structured');
  const role=(await db.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];if(role.rolsuper||role.rolbypassrls)throw Error('Restricted read-only database role required');
  const columns=(await db.query('SELECT table_schema,table_name,column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema=ANY($1::text[]) ORDER BY table_schema,table_name,ordinal_position',[binding.schemas])).rows;
  const relations=(await db.query(`SELECT tc.table_schema,tc.table_name,kcu.column_name,ccu.table_schema AS foreign_schema,ccu.table_name AS foreign_table,ccu.column_name AS foreign_column FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON kcu.constraint_name=tc.constraint_name AND kcu.constraint_schema=tc.constraint_schema JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name=tc.constraint_name AND ccu.constraint_schema=tc.constraint_schema WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema=ANY($1::text[])`,[binding.schemas])).rows;
  await db.query('COMMIT');return {columns,relations};
 }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}finally{db.release();await pool.end();}
}
module.exports.describe=describe;

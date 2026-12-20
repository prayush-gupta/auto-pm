'use strict';
async function check(pool){const names=require('./relations.json').map(r=>r.relation),rows=(await pool.query("SELECT n.nspname||'.'||c.relname AS name,c.relrowsecurity,c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname||'.'||c.relname=ANY($1::text[])",[names])).rows;if(rows.length!==names.length||rows.some(r=>!r.relrowsecurity||!r.relforcerowsecurity))throw Object.assign(Error('Apply the additive reporting migration with forced project RLS before using Reports'),{status:503});return true;}
module.exports={check};

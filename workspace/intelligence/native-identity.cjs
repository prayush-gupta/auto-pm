'use strict';
async function verify({pool,binding,source,actorId}){
 if(!['openproject','outline'].includes(source.kind))return true;
 if(binding.aclMode!=='native'||!pool)return false;
 const principal=binding.nativePrincipalIds?.[actorId],account=binding.nativeAccountExternalIds?.[actorId];if(!principal||!account)return false;
 const row=(await pool.query('SELECT managed,protected,status,observed,last_verified_at FROM iam.managed_accounts WHERE system=$1 AND external_id=$2 AND user_id=$3',[source.kind,account,actorId])).rows[0];
 return row?.managed===true&&row.protected===false&&row.status==='verified'&&!!row.last_verified_at&&row.observed?.enabled===true&&row.observed?.excessPrivilege===false&&row.observed?.globalPrivilege===false;
}
module.exports={verify};

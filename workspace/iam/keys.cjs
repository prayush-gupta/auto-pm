'use strict';
const crypto=require('node:crypto'),fs=require('node:fs/promises'),path=require('node:path');
const {transaction}=require('./transaction.cjs');
function keyring({pool,directory,secrets,now=Date.now}){
 async function keyPath(kid){if(!/^[0-9a-f-]{36}$/.test(kid))throw Error('Invalid signing key identifier');await fs.mkdir(directory,{recursive:true,mode:0o700});const root=await fs.realpath(directory);return path.join(root,kid+'.sealed');}
 return {
  async rotate({emergency=false}={}){
   return transaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('iam:signing-keys',0))");
    const old=(await db.query('SELECT kid,created_at FROM iam.signing_keys WHERE retired_at IS NULL AND revoked_at IS NULL FOR UPDATE')).rows[0];
    if(old&&!emergency&&now()-+new Date(old.created_at)<90*86400000)return {kid:old.kid,rotated:false};
    const kid=crypto.randomUUID(),pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
    await fs.writeFile(await keyPath(kid),secrets.seal({privateKey:pair.privateKey},kid),{mode:0o600,flag:'wx'});
    if(old)await db.query('UPDATE iam.signing_keys SET retired_at=$2::timestamptz,valid_until=$3::timestamptz,revoked_at=CASE WHEN $4::boolean THEN $2::timestamptz ELSE NULL END WHERE kid=$1',[old.kid,new Date(now()),emergency?new Date(now()):require('../timeout-policy.cjs').date('security.keyGrace',now()),emergency]);
    if(emergency)await db.query('UPDATE iam.signing_keys SET retired_at=coalesce(retired_at,$1),revoked_at=coalesce(revoked_at,$1),valid_until=$1',[new Date(now())]);
    if(emergency)await db.query("INSERT INTO iam.revocations(key_id,reason) SELECT kid,'emergency_key_rotation' FROM iam.signing_keys WHERE revoked_at IS NOT NULL");
    await db.query('INSERT INTO iam.signing_keys(kid,public_key,created_at) VALUES($1,$2,$3)',[kid,pair.publicKey,new Date(now())]);
    return {kid,rotated:true};
   });
  },
  async resolve(kid){const row=(await pool.query('SELECT * FROM iam.signing_keys WHERE kid=$1',[kid])).rows[0];return row?{publicKey:row.public_key,revoked:!!row.revoked_at,validUntil:row.valid_until?Math.floor(require('../timeout-policy.cjs').timestamp(row.valid_until)/1000):Infinity}:null;},
  async issuerKey(){const row=(await pool.query('SELECT kid FROM iam.signing_keys WHERE retired_at IS NULL AND revoked_at IS NULL')).rows[0];if(!row)throw Error('No active issuer key');const sealed=await fs.readFile(await keyPath(row.kid),'utf8');return {kid:row.kid,privateKey:secrets.open(sealed,row.kid).privateKey};}
 };
}
module.exports={keyring};

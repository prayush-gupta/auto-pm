'use strict';
const crypto=require('node:crypto');
const ISSUER='auto-pm-execution-authority';
const AUDIENCES=Object.freeze(['auto-pm:n8n','auto-pm:tool-gateway','auto-pm:callback','auto-pm:runner']);
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
function required(claims) {
 for(const k of ['jti','executionId','userId','serviceId','workspaceId','projectId','kid'])if(typeof claims[k]!=='string'||!claims[k])throw Error('Invalid token scope');
 for(const k of ['actions','resources'])if(!Array.isArray(claims[k])||!claims[k].length||claims[k].some(v=>typeof v!=='string'||!v))throw Error('Invalid token restrictions');
 if(!Number.isSafeInteger(claims.authorizationVersion)||claims.authorizationVersion<1)throw Error('Invalid authorization version');
}
function issue({privateKey,kid,execution,audience,now=Math.floor(Date.now()/1000),lifetime=300}) {
 const configured=require('../timeout-policy.cjs').seconds('security.token');
 if(!AUDIENCES.includes(audience)||!Number.isInteger(now)||!Number.isInteger(lifetime)||lifetime<1)throw Error('Invalid issuance parameters');
 lifetime=Math.min(lifetime,300,Math.max(1,Math.floor(configured??300)));
 const key=crypto.createPrivateKey(privateKey);
 if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1')throw Error('ES256 P-256 key required');
 const claims={...execution,iss:ISSUER,aud:audience,jti:crypto.randomUUID(),kid,iat:now,exp:now+lifetime};
 required(claims);
 const data=encode({alg:'ES256',typ:'JWT',kid})+'.'+encode(claims);
 const signature=crypto.sign('sha256',Buffer.from(data),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
 return data+'.'+signature;
}
async function verify(token,{audience,resolveKey,authoritativeCheck,now=Math.floor(Date.now()/1000),tolerance=0}) {
 if(typeof token!=='string'||token.length>16384||!AUDIENCES.includes(audience)||!Number.isInteger(tolerance)||tolerance<0||tolerance>15)throw Error('Invalid token');
 const parts=token.split('.');if(parts.length!==3||parts.some(p=>!p||!/^[A-Za-z0-9_-]+$/.test(p)))throw Error('Malformed token');
 let header,claims;try{header=JSON.parse(Buffer.from(parts[0],'base64url'));claims=JSON.parse(Buffer.from(parts[1],'base64url'));}catch{throw Error('Malformed token');}
 if(header.alg!=='ES256'||header.typ!=='JWT'||header.kid!==claims.kid||claims.iss!==ISSUER||claims.aud!==audience)throw Error('Token issuer, algorithm or audience mismatch');
 required(claims);
 const configured=require('../timeout-policy.cjs').seconds('security.token');
 if(!Number.isInteger(claims.iat)||!Number.isInteger(claims.exp)||claims.iat>now+tolerance||claims.exp<=claims.iat||claims.exp<=now-tolerance||claims.exp-claims.iat>Math.min(300,configured??300))throw Error('Token expired or invalid lifetime');
 const record=await resolveKey(header.kid);
 if(!record||record.revoked||record.validUntil<=now)throw Error('Revoked or unavailable signing key');
 const key=crypto.createPublicKey(record.publicKey),sig=Buffer.from(parts[2],'base64url');
 if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1'||sig.length!==64||!crypto.verify('sha256',Buffer.from(parts[0]+'.'+parts[1]),{key,dsaEncoding:'ieee-p1363'},sig))throw Error('Invalid signature');
 if(typeof authoritativeCheck!=='function'||await authoritativeCheck(claims)!==true)throw Error('Execution authority revoked or unavailable');
 return claims;
}
module.exports={ISSUER,AUDIENCES,issue,verify};

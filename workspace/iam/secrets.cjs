'use strict';
const crypto=require('node:crypto');
function secretStore(key) {
 if(!Buffer.isBuffer(key)||key.length!==32)throw Error('Separately protected 256-bit encryption key required');
 return {
  seal(value,context) {
   const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
   cipher.setAAD(Buffer.from(context));const data=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
   return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');
  },
  open(sealed,context) {
   const data=Buffer.from(sealed,'base64url');if(data.length<29)throw Error('Invalid encrypted credential');
   const decipher=crypto.createDecipheriv('aes-256-gcm',key,data.subarray(0,12));decipher.setAAD(Buffer.from(context));decipher.setAuthTag(data.subarray(12,28));
   return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8'));
  }
 };
}
module.exports={secretStore};

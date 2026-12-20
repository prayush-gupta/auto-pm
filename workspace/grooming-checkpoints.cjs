'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {hash}=require('./project-prompts/catalog.cjs');
// Store only completed, validated stages. The outbox volume survives service
// replacement; request hashes fence reuse to identical evidence and model inputs.
function create(root=process.env.AUTO_PM_LIVE_OUTBOX_DIR){
 if(!root)return {get:async()=>null,put:async()=>{}};
 const directory=path.join(root,'grooming-checkpoints');
 const filename=key=>{if(!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid grooming checkpoint key');return path.join(directory,key+'.json');};
 return {
  async get(key){try{const saved=JSON.parse(await fs.readFile(filename(key),'utf8'));return saved.version===1&&saved.key===key&&saved.digest===hash(saved.value)?saved.value:null;}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return null;throw error;}},
  async put(key,value){await fs.mkdir(directory,{recursive:true,mode:0o700});const target=filename(key),temporary=target+'.'+randomUUID()+'.tmp';try{await fs.writeFile(temporary,JSON.stringify({version:1,key,digest:hash(value),value}),{mode:0o600,flag:'wx'});await fs.rename(temporary,target);}finally{await fs.unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}},
 };
}
module.exports={create,key:(stage,input)=>hash(['grooming-checkpoint-v1',stage,input])};

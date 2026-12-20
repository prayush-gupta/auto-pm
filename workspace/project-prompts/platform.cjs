'use strict';
// Platform defaults have no project owner. Project context is needed only for tests.
async function list(pool){
 const {catalog}=require('./catalog.cjs');
 const heads=(await pool.query('SELECT * FROM pm_prompts.system_heads')).rows;
 const revisions=(await pool.query(`SELECT r.key,r.revision,r.instructions FROM pm_prompts.system_revisions r JOIN pm_prompts.system_heads h ON h.key=r.key WHERE r.revision=h.active OR r.revision=h.draft`)).rows;
 return Object.values(catalog).filter(entry=>!entry.key.startsWith('runner.')).map(entry=>{
  const head=heads.find(h=>h.key===entry.key);
  const active=head?.active?revisions.find(r=>r.key===entry.key&&r.revision===head.active)?.instructions:entry.defaultInstructions;
  const draft=head?.draft?revisions.find(r=>r.key===entry.key&&r.revision===head.draft)?.instructions:null;
  if(!active)throw Error('Active system prompt text is unavailable.');
  return {key:entry.key,role:entry.role,name:entry.name,description:entry.description,rules:entry.rules,maxChars:entry.maxChars,version:head?.version||0,activeInstructions:active,instructions:draft??active};
 });
}
module.exports={list};

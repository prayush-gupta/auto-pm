'use strict';
// Preserve explicit business rationale without dumping unrestricted project JSON.
const fields=['status','rationale','reason','alternatives','supersedes','supersededBy','owner','dueDate'];
function renderList(items){
 const scalar=v=>typeof v==='string'||typeof v==='number'?String(v).slice(0,4000):'';
 return (Array.isArray(items)?items:[]).slice(0,500).map(item=>{
  if(typeof item==='string')return '- '+item.slice(0,4000);
  if(!item||typeof item!=='object')return '';
  const title=scalar(item.title||item.summary||item.rationale)||'Recorded item';
  return '- '+title+fields.flatMap(key=>{
   const value=Array.isArray(item[key])?item[key].map(scalar).filter(Boolean).join('; '):scalar(item[key]);
   return value?['\n  '+key+': '+value]:[];
  }).join('');
 }).filter(Boolean).join('\n');
}
module.exports={renderList};

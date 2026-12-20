'use strict';
function reconciliationEnabled(text=''){
 const flags=[...String(text).matchAll(/^- \[([ xX])\] Reconciliation grooming[ \t]*\r?$/gm)];
 return /^[xX]$/.test(flags.at(-1)?.[1]||'');
}
function stripGroomingFlag(text=''){
 return String(text).replace(/\n*^- \[[ xX]\] Reconciliation grooming[ \t]*\r?$/gm,'').trimEnd();
}
function setReconciliationFlag(text,enabled=true){
 return String(text).replace(/\n*^- \[[ xX]\] Reconciliation grooming[ \t]*\r?$/gm,'').trimEnd()+'\n\n- ['+(enabled?'x':' ')+'] Reconciliation grooming';
}
module.exports={reconciliationEnabled,stripGroomingFlag,setReconciliationFlag};

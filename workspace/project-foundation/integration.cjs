'use strict';
const {check}=require('./revision.cjs');
function context(state,history){
 check(!state.migrationPending,'Review migration first');
 return {head:state.head,components:state.components,plans:state.plans,work:state.work,
  uncertainties:state.uncertainties,drafts:state.drafts,discovery:state.discovery,
  revisions:history.flatMap(row=>row.event.revision?[row.event.revision]:[])};
}
// Internal observation only. No client action writes evidence.
function observe(state,c,ctx){
 const work=state.work.find(w=>w.id===c.workId&&w.projectId===ctx.id);
 check(work&&['underway','completed','verified','drift'].includes(c.status),'Unknown work or state');
 if(c.status==='verified')check(c.evidence?.projectId===ctx.id&&c.evidence.workId===work.id&&
  c.evidence.evidenceRevision&&c.evidence.status==='ready'&&!c.evidence.invalidated,'Verification required');
 work.status=c.status;
 work.evidence=c.evidence;
 return {type:c.type,workId:c.workId,status:c.status,evidence:c.evidence};
}
async function prerequisites(state,planDigest,keys,verify){
 const plan=state.plans.find(p=>p.digest===planDigest);
 check(plan&&!plan.reassess,'Reassess plan');
 for(const key of keys){
  check(plan.keys.includes(key),'Unknown prerequisite');
  const component=state.components.find(c=>c.key===key);
  const work=state.work.find(w=>w.key===key&&w.revision===component?.revision);
  if(!component||work&&work.status!=='verified')return false;
  const proof=await verify(component,work);
  if(proof?.status!=='ready'||!proof.evidenceRevision||proof.invalidated||proof.projectId!==plan.projectId||
   work&&(proof.workId!==work.id||proof.evidenceRevision!==work.evidence.evidenceRevision))return false;
 }
 return true;
}
module.exports={context,observe,prerequisites};

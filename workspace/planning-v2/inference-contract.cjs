'use strict';
const {validate}=require('./contracts.cjs');
const work=require('./work-first-contracts.cjs');
const names={epics:'epic',stories:'story',merge:'merge',consolidate:'consolidation'};
function format(snapshot,key,messages){
 const pinned=snapshot.contracts;
 const name=names[key]||key;
 if(!pinned?.[name+'Input']||!pinned?.[name+'Output'])throw Object.assign(Error('Saved planning contracts are missing; create a new reviewed run.'),{code:'PINNED_CONTRACT_MISSING'});
 // Guidance belongs to the saved run, outside the per-step input contract.
 // Verify it before separating it for validation. Send the original messages.
 const {sharedGuidance,...request}=JSON.parse(messages[1].content);
 if(!require('node:util').isDeepStrictEqual(sharedGuidance,snapshot.sharedGuidance||undefined))
  throw Object.assign(Error('Planning guidance differs from the saved run'),{code:'PROMPT_EVIDENCE_CHANGED',status:409});
 validate(pinned[name+'Input'],request);
 return work.outputSchema(key,request,pinned);
}
module.exports={format};

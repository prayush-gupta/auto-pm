'use strict';
// A schema/coverage correction may be retried. An uncertain, quarantined or
// already-owned provider call needs reconciliation, never an identical replay.
function requiresRecovery(error){
 if(require('../inference-orchestrator.cjs').canSplit(error))return true;
 if(error?.noRetry||error?.providerError||/^CLOSED_|^KEY_|^MODEL_BINDING_/.test(error?.code||''))return true;
 if(['PLANNING_OUTPUT_LIMIT','PLANNING_CONTEXT_LIMIT','PLANNING_MINIMUM_BATCH_LIMIT'].includes(error?.code))return true;
 return ['PLANNING_MODEL_CHANGED','PINNED_CONTRACT_MISSING','MODEL_LANE_QUARANTINED','reconciliation_required','in_progress','request_conflict','replay_unavailable','scope_denied','IAM_DENIED','EXECUTION_SUPERSEDED','RUN_ALREADY_ACTIVE','INJECTED_INTERRUPTION'].includes(error?.code||error?.disposition)||[401,403].includes(error?.status)||/model lane is quarantined|retained result requires reconciliation|call is in progress|recovered lane fence changed|no retained call for this operation/i.test(error?.message||'');
}
module.exports={requiresRecovery};

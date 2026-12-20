'use strict';

// Input is an authoritative, transaction-consistent snapshot, never request JSON.
const ROLES = Object.freeze(['administrator','project_manager','contributor','approver','viewer','auditor']);
const CAPABILITIES = Object.freeze({
 'requirements.generate':['contributor'], 'execution.functional.start':['contributor'],
 'artifacts.publish':['contributor'], 'development.execute':['project_manager','contributor'],
 'qa.execute':['contributor'], 'approval.decide':['project_manager'],
 'audit.project.export':['project_manager'], 'workflows.manage':['administrator']
});
const DELEGABLE = ['requirements.generate','execution.functional.start','artifacts.publish','qa.execute'];
// Columns follow ROLES. P and D confer no grant from that role.
const RULES = Object.freeze({
 'users.invite':'ADDDDD', 'users.lifecycle':'ADDDDD', 'roles.platform.assign':'ADDDDD',
 'workspaces.manage':'ADDDDD','integrations.manage':'ADDDDD','projects.create':'AADDDD',
 'memberships.manage':'ALDDDD','capabilities.manage':'ALDDDD','ai.policy.configure':'ADDDDD',
 'reconciliation.configure':'ADDDDD','workflows.manage':'CDDDDD',
 'reporting.use':'AAAAAA','content.view':'PAAAAP','project.configure':'PADDDD','plans.edit':'PAODDD',
 'requirements.generate':'PACDDD','requirements.edit':'PAODDD','documents.generate':'PAADDD',
 'documents.edit':'PAODDD','artifacts.publish':'PACDDD','approval.submit':'PAADDD',
 'approval.decide':'PCDRDD','reviews.view':'PAORDD','execution.summary':'PAAAAP',
 'execution.output':'PAORDD','execution.functional.start':'PACDDD','development.execute':'PCCDDD',
 'execution.control':'PAODDD','clarification.functional.answer':'PAODDD',
 'clarification.review.answer':'PRORDD','qa.execute':'PACDDD',
 'audit.view':'ADDDDA','audit.project.view':'AADDDA',
 'review.history':'PAORDD','audit.project.export':'ACDDDA',
 'audit.integrity.verify':'ADDDDA','audit.modify':'DDDDDD','recovery.modify':'DDDDDD'
});
const ADMIN_OPS = new Set(['users.invite','users.lifecycle','roles.platform.assign','workspaces.manage',
 'integrations.manage','ai.policy.configure','reconciliation.configure','workflows.manage']);
function authentication(snapshot, privileged, now=Date.now()) {
 if(snapshot.maintenance===true)return 'maintenance';
 const {identity,session}=snapshot;
 if (!identity?.id || identity.status!=='active' || identity.protected) return 'identity_inactive';
 if(snapshot.serviceAuthority){
  const authority=snapshot.serviceAuthority;
  if(privileged||!['service','agent'].includes(identity.type)||authority.valid!==true||authority.serviceId!==identity.id||
   !Number.isFinite(authority.expiresAt)||authority.expiresAt<=now)return 'service_authority_invalid';
  return null;
 }
 if (!session || session.userId!==identity.id || session.valid!==true || session.providerEnabled!==true ||
     !Number.isFinite(session.expiresAt) || session.expiresAt<=now) return 'session_invalid';
 if(session.authenticationMethod==='local')return null;
 const age=now-session.verifiedAt;
 const freshness=require('../timeout-policy.cjs').get('security.providerFreshness');
 if (!Number.isFinite(age) || age<0 || age>Math.min(freshness??60000,session.providerAvailable===true?2000:60000)) return 'provider_stale';
 if (privileged && (session.providerAvailable!==true || session.mfa!==true ||
     !Number.isFinite(session.authenticatedAt) || now-session.authenticatedAt<0 || require('../timeout-policy.cjs').get('security.stepUp')!==null&&now-session.authenticatedAt>require('../timeout-policy.cjs').get('security.stepUp'))) return 'step_up_required';
 return null;
}
function inScope(assignment, scope, operation) {
 if (assignment.scope==='platform') return assignment.role==='administrator' || (assignment.role==='auditor' && operation.startsWith('audit.'));
 if (!scope?.workspaceId || assignment.workspaceId!==scope.workspaceId) return false;
 if (assignment.scope==='workspace') return ['project_manager','viewer','auditor'].includes(assignment.role);
 return assignment.scope==='project' && assignment.role!=='administrator' && !!scope.projectId && assignment.projectId===scope.projectId;
}
function evaluate(snapshot, request, now=Date.now()) {
 const deny=reason=>({allowed:false,reason});
 const row=RULES[request.operation];
 if (!row) return deny('unknown_operation');
 const settingsRead=request.operation==='integrations.manage'&&request.readOnly===true;
 const privileged=(!settingsRead&&ADMIN_OPS.has(request.operation))||request.privileged===true||
  (request.operation==='audit.project.export'&&!request.scope?.projectId);
 const failure=authentication(snapshot,privileged,now);
 if (failure) return deny(failure);
 return grants(snapshot,request,row,deny);
}
function permitsResearchPoll(state,scope){
 const actor=state.identity;
 if(state.maintenance!==false||!actor||actor.status!=='active'||actor.protected||['service','agent'].includes(actor.type))return false;
 const required=scope.projectId?['content.view','requirements.edit']:['projects.create'];
 return required.every(operation=>grants(state,{scope,operation,interfaceAction:true},RULES[operation],reason=>({allowed:false,reason})).allowed);
}
function grants(snapshot,request,row,deny){
 const {identity}=snapshot, resource=request.resource;
 if (resource && (resource.workspaceId!==request.scope?.workspaceId || resource.projectId!==request.scope?.projectId)) return deny('resource_scope');
 if (snapshot.restrictions?.includes(request.operation)) return deny('mandatory_restriction');
 if(snapshot.serviceAuthority&&(snapshot.serviceAuthority.workspaceId!==request.scope?.workspaceId||snapshot.serviceAuthority.projectId!==request.scope?.projectId))return deny('service_scope');
 if (['service','agent'].includes(identity.type) && !snapshot.serviceActions?.includes(request.operation)) return deny('service_policy');
 if (!request.interfaceAction && request.operation==='approval.decide') {
  if (!resource || resource.version!==request.version || !resource.reviewers?.includes(identity.id)) return deny('review_or_version');
  if ([resource.initiatorId,resource.submitterId,resource.executionIdentityId,...(resource.authorIds||[])].includes(identity.id)) return deny('separation_of_duties');
 }
 if (!request.interfaceAction && request.operation==='artifacts.publish' && (!resource || resource.approvedVersion!==resource.version)) return deny('approval_required');
 if(request.operation==='reporting.use'){const member=(snapshot.assignments||[]).find(a=>a.userId===identity.id&&!a.revoked&&a.scope==='project'&&a.projectId===request.scope?.projectId&&a.workspaceId===request.scope?.workspaceId);return member?{allowed:true,reason:'project_membership',assignmentId:member.id}:deny('project_membership_required');}
 for (const assignment of [...(snapshot.assignments||[])].sort((a,b)=>(a.role==='administrator'?-1:0)-(b.role==='administrator'?-1:0))) {
  if (assignment.userId!==identity.id || assignment.revoked || !inScope(assignment,request.scope,request.operation)) continue;
  const column=ROLES.indexOf(assignment.role); if(column<0) continue;
  const grant=row[column];
  const owned=resource && (resource.ownerId===identity.id || resource.assigneeIds?.includes(identity.id));
  const reviewed=resource?.reviewers?.includes(identity.id);
  const capable=(CAPABILITIES[request.operation]||[]).includes(assignment.role) &&
   (snapshot.capabilities||[]).some(c=>c.assignmentId===assignment.id && c.capability===request.operation && !c.revoked);
  if (grant==='A' || grant==='L' || (request.interfaceAction===true && ['O','R'].includes(grant)) || (grant==='C' && capable) || (grant==='O' && owned) || (grant==='R' && reviewed)) return {allowed:true,reason:'role_grant',assignmentId:assignment.id};
 }
 return deny('no_grant');
}
function delegate(snapshot, request, now=Date.now(),{revocation=false}={}) {
 const deny=reason=>({allowed:false,reason});
 if (request.targetId===snapshot.identity?.id) return deny('self_elevation');
 if (request.targetProtected || request.role==='super_administrator') return deny('protected_identity');
 if (!ROLES.includes(request.role)) return deny('unknown_role');
 const op=request.capability?'capabilities.manage':'memberships.manage';
 const failure=authentication(snapshot,true,now); if(failure) return deny(failure);
 const allowed=evaluate(snapshot,{operation:op,scope:request.scope},now); if(!allowed.allowed) return allowed;
 const assignment=snapshot.assignments.find(a=>a.id===allowed.assignmentId);
 if(request.capability && !CAPABILITIES[request.capability]?.includes(request.role)) return deny('ineligible_capability');
 if(assignment.role==='project_manager' && (request.scope?.type!=='project' ||
    !['contributor','approver','viewer'].includes(request.role) || (request.capability && !DELEGABLE.includes(request.capability)))) return deny('delegation_limit');
 const independent=request.independentAuthorization;
 if(snapshot.session?.authenticationMethod!=='local'&&!revocation&&(request.role==='administrator'||request.capability==='workflows.manage') &&
    (!independent || independent.verified!==true || !independent.actorId || independent.actorId===snapshot.identity.id || independent.actorId===request.targetId ||
    independent.targetId!==request.targetId || independent.operation!==(request.capability||'roles.platform.assign') ||
    typeof independent.expiresAt!=='number' || Number.isNaN(independent.expiresAt) || independent.expiresAt<=now)) return deny('independent_authorization_required');
 return allowed;
}
function permitsAudit(state,scope){
 const actor=state.identity;
 return state.maintenance===false&&actor?.status==='active'&&!actor.protected&&!['service','agent'].includes(actor.type)&&
 ['content.view','plans.edit'].every(operation=>grants(state,{scope,operation,interfaceAction:true},RULES[operation],reason=>({allowed:false,reason})).allowed);
}
module.exports={permitsAudit,ROLES,CAPABILITIES,RULES,authentication,evaluate,delegate,permitsResearchPoll};

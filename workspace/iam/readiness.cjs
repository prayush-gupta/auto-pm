'use strict';
const DAY=86400000;
function assess({kind,startedAt,endedAt,count,coverage,unexplainedDifferences=0,privilegeExpansions=0,criticalHighDefects=0,externalMutations=0,protectedModifications=0,crossProjectLeaks=0,evidenceVerified=false}) {
 if(!['shadow','pilot'].includes(kind))throw Error('Unknown readiness assessment');
 const minimum=kind==='shadow'?500:100;
 const failures=[];
 if(!Number.isFinite(startedAt)||!Number.isFinite(endedAt)||endedAt-startedAt<7*DAY)failures.push('seven_consecutive_days');
 if(!Number.isInteger(count)||count<minimum)failures.push('representative_operation_count');
 const required=['rolePermissionPairs','allowAndDeny','assignedAndUnassigned','capabilities','ownershipAndReview','suspension','multipleRoles','authenticationAndMfa','separationOfDuties'];
 for(const key of required)if(coverage?.[key]!==true)failures.push('coverage:'+key);
 for(const [key,value] of Object.entries({unexplainedDifferences,privilegeExpansions,criticalHighDefects,externalMutations,protectedModifications,crossProjectLeaks}))if(value!==0)failures.push(key);
 if(!evidenceVerified)failures.push('verified_evidence');
 // This function can only prepare a review package, never approve a human gate.
 return {readyForReview:failures.length===0,humanApproved:false,failures};
}
module.exports={assess};

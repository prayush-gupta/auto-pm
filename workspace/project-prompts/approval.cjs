'use strict';
// Self-approval is an explicit administrator policy, independent of user count.
// Recheck the actor's current administrative authority at every boundary.
async function status(db,project,actor){
 const row=(await db.query('SELECT pm_prompts.can_self_approve($1,$2) AS eligible,s.enabled FROM (SELECT $1::uuid AS project) p LEFT JOIN pm_prompts.self_approval s ON s.project_id=p.project',[project,actor])).rows[0];
 return {eligible:row?.eligible===true,enabled:row?.enabled===true,allowed:row?.eligible===true&&row?.enabled===true};
}
async function allowed(db,project,actor){return (await status(db,project,actor)).allowed;}
async function systemAllowed(db,actor){return (await db.query('SELECT EXISTS(SELECT 1 FROM pm_prompts.self_approval WHERE enabled AND pm_prompts.can_self_approve(project_id,$1)) AS allowed',[actor])).rows[0]?.allowed===true;}
async function lock(db,{write=false}={}){
 await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
 await db.query(write?"SELECT pg_advisory_xact_lock(hashtext('prompt-self-approval-policy'))":"SELECT pg_advisory_xact_lock_shared(hashtext('prompt-self-approval-policy'))");
}
async function testAllowed(db,test){
 if(test.summary?.approvalMode==='administrator-self')return allowed(db,test.project_id,test.tester);
 return !!(await db.query('SELECT 1 FROM pm_prompts.testers WHERE project_id=$1 AND actor=$2 AND pm_prompts.tester_current_access($1,$2)',[test.project_id,test.tester])).rowCount;
}
module.exports={status,allowed,systemAllowed,lock,testAllowed};

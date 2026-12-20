'use strict';
async function evidence(pool,test){
 const selfApproved=test.summary?.approvalMode==='administrator-self';
 const selfApprovalAllowed=selfApproved&&await require('./approval.cjs').allowed(pool,test.project_id,test.tester);
 const current=(await pool.query('SELECT pm_prompts.tester_current_access($1,$2) AS allowed',[test.project_id,test.tester])).rows[0]?.allowed;
 const assigned=(await pool.query('SELECT 1 FROM pm_prompts.testers WHERE project_id=$1 AND actor=$2',[test.project_id,test.tester])).rowCount;
 if(selfApproved?!selfApprovalAllowed:!current||!assigned)throw Object.assign(Error('Prompt approval eligibility or tester access changed; run the suite under the current policy.'),{status:403});
 const project=(await pool.query('SELECT id,name,content,parent_project_id FROM pm_workspace.features WHERE id=$1',[test.project_id])).rows[0];
 if(!project)throw Object.assign(Error('Attested project is unavailable.'),{status:403});
 if(require('./catalog.cjs').definition(test.key).adapter==='application')return require('./application.cjs').preview(pool,test.project_id,test.tester,test.key);
 if(test.key==='assistant.answer')return require('./assistant.cjs').context(pool,test.project_id,test.tester,{preview:true});
 return require('./native-preview.cjs').featurePreview(pool,{project,actor:test.tester,key:test.key,workPackageId:Number(test.preview_work_package_id)});
}
module.exports={evidence};

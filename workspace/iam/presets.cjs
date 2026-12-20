'use strict';
const PRESETS=Object.freeze({
 business_analyst:{role:'contributor',capabilities:['requirements.generate','execution.functional.start']},
 developer:{role:'contributor',capabilities:['development.execute','qa.execute']},
 qa_engineer:{role:'contributor',capabilities:['qa.execute']},
 documentation_specialist:{role:'contributor',capabilities:['execution.functional.start','artifacts.publish']},
 product_owner:{role:'approver',capabilities:[]},project_manager:{role:'project_manager',capabilities:[]},
 automation_administrator:{role:'administrator',capabilities:['workflows.manage']}
});
module.exports={PRESETS};

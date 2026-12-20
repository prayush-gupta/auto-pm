'use strict';

// Page research needs the complete evidence bundle. Only the reply is elastic.
function fitResearchReply(capacity,body){
 const budgets=require('./profile-capacity.cjs');
 const budget=budgets.limits(capacity,{contextTokens:body.options.num_ctx,outputTokens:body.options.num_predict});
 const available=budget.contextTokens-budget.marginTokens-budgets.inputBudget(budget,body).estimatedInputTokens;
 if(available>=budget.outputTokens)return body.options.num_predict;
 // A smaller allowance is unlikely to fit a structured page and its citations.
 if(available<1024)budgets.check(budget,body);
 return available;
}
module.exports={fitResearchReply};

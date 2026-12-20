'use strict';
const values=require('./request-budgets.json');
const foundationMaxMs=values.foundation.outerMs-values.foundation.finalizeMs;
const inferenceMs=values.model.maxAttemptMs+values.bridge.finalizeMs;
const inferenceProxyMs=inferenceMs+values.bridge.finalizeMs;
function foundationAttemptMs(expectedRuntimeMs){
 if(!Number.isFinite(expectedRuntimeMs)||expectedRuntimeMs<=0)throw Error('Reviewed expected suite runtime required');
 const budget=Math.max(values.foundation.minAttemptMs,2*expectedRuntimeMs);
 if(budget>foundationMaxMs)throw Error('Foundation validation exceeds the 29-minute synchronous budget; split the reviewed suite or use asynchronous validation');
 return budget;
}
module.exports={...values,foundationMaxMs,foundationAttemptMs,inferenceMs,inferenceProxyMs,maxHttpMs:inferenceProxyMs};

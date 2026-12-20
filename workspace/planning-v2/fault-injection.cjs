'use strict';
// Fault hooks are unavailable outside explicitly labelled disposable runs.
function checkpoint(name){
 if(process.env.AUTO_PM_PLANNING_FAULT!==name)return;
 if(process.env.AUTO_PM_FIXTURE_PURPOSE!=='auto-pm-disposable-tests'||!/^[a-f0-9]{32}$/.test(process.env.AUTO_PM_FIXTURE_RUN||''))throw Error('Fault injection requires a disposable fixture');
 throw Object.assign(Error('Injected interruption: '+name),{code:'INJECTED_INTERRUPTION',checkpoint:name});
}
module.exports={checkpoint};

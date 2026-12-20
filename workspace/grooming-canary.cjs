const {timingSafeEqual}=require('node:crypto');

function matchesCanary(env,provided,body,admission){
  const key=env.AUTO_PM_CANARY_KEY;
  if(typeof provided!=='string'||!key||key.length<32)return false;
  const actual=Buffer.from(provided),expected=Buffer.from(key);
  if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return false;
  if(!Number.isSafeInteger(body.project_id)||body.project_id<1||body.project_id===3||
     !Number.isSafeInteger(body.work_package_id)||body.work_package_id<1)return false;
  return String(body.project_id)===env.AUTO_PM_CANARY_TRACKER_PROJECT_ID&&
    String(body.work_package_id)===env.AUTO_PM_CANARY_WORK_PACKAGE_ID&&
    (admission?body.event_id:body.trigger_id)===env.AUTO_PM_CANARY_EVENT_ID&&
    new RegExp('^'+body.work_package_id+':\\d+$').test(env.AUTO_PM_CANARY_EVENT_ID||'');
}

module.exports={matchesCanary};

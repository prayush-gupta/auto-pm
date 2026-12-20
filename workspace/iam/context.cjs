'use strict';
const {AsyncLocalStorage}=require('node:async_hooks');
const {authorized}=require('./transaction.cjs');
const storage=new AsyncLocalStorage(),RAW=Symbol('iam.rawPool');
function scopedPool(pool,{enabled=()=>process.env.AUTO_PM_IAM_MODE==='enforce',refreshProvider,servicePool}={}) {
 return new Proxy(pool,{get(target,key){
  if(key===RAW)return target;
  if(key==='query')return async(...args)=>{
   if(!enabled())return target.query(...args);
   const scope=storage.getStore();if(servicePool&&(!scope||scope.service))return servicePool.query(...args);if(!scope)throw Object.assign(Error('Worker or request authorization context required'),{code:'IAM_CONTEXT_REQUIRED'});
   return authorized(target,scope.context,scope.request,db=>db.query(...args),{refreshProvider:scope.refreshProvider||refreshProvider,trustedState:scope.trustedState});
  };
  if(key==='connect')return async()=>{
   if(!enabled())return target.connect();
   const scope=storage.getStore();if(servicePool&&(!scope||scope.service))return servicePool.connect();if(!scope)throw Object.assign(Error('Worker or request authorization context required'),{code:'IAM_CONTEXT_REQUIRED'});
   const db=await target.connect();let active=false,discard=false;
   // Each standalone statement wraps several SQL calls in a transaction.
   // Queue the entire wrapper, not just the individual node-postgres calls.
   let tail=Promise.resolve(),released=false,pending=0;
   async function execute(sql,values){
    const command=typeof sql==='string'?sql.trim():sql?.text?.trim();
    try {
     if(/^BEGIN\b|^START TRANSACTION\b/i.test(command)){
      const result=await db.query(sql,values);active=true;
      await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('iam:administration',0))");
      await db.query("SELECT set_config('iam.actor_id',$1,true),set_config('iam.session_id',$2,true)",[scope.context.actorId,scope.context.sessionId]);
      const {snapshot}=require('./transaction.cjs'),{evaluate}=require('./policy.cjs');
      const state=scope.trustedState||await snapshot(db,scope.context.actorId,scope.context.sessionId);
      if(scope.refreshProvider)state.session=await scope.refreshProvider(db,state.session,scope.context);
      const decision=evaluate(state,scope.request);if(!decision.allowed)throw Object.assign(Error('Access denied'),{code:'IAM_DENIED'});
      await db.query("SELECT set_config('iam.workspace_id',$1,true),set_config('iam.project_id',$2,true),set_config('iam.operation',$3,true),set_config('iam.resource_id',$4,true),set_config('iam.resource_kind',$5,true),set_config('iam.resource_version',$6,true),set_config('iam.execution_id',$7,true)",
       [scope.request.scope?.workspaceId||'',scope.request.scope?.projectId||'',scope.request.operation,scope.request.resource?.id||'',scope.request.resource?.kind||'',String(scope.request.version??scope.request.resource?.version??''),scope.context.executionId||'']);
      await db.query("SELECT set_config('iam.interface_action',$1,true)",[scope.request.interfaceAction===true?'true':'false']);
      return result;
     }
     if(active){const result=await db.query(sql,values);if(/^(COMMIT|ROLLBACK)\b/i.test(command))active=false;return result;}
     return await authorized({connect:async()=>({query:db.query.bind(db),release(broken){if(broken)discard=true;}})},scope.context,scope.request,connection=>connection.query(sql,values),{refreshProvider:scope.refreshProvider,trustedState:scope.trustedState});
    }catch(error){if(active){try{await db.query('ROLLBACK');}catch{discard=true;}active=false;}throw error;}
   }
   function finish(){
    if(active)void db.query('ROLLBACK').then(()=>db.release(true),()=>db.release(true));
    else db.release(discard);
   }
   return {
    query(sql,values){
     if(released)return Promise.reject(Error('Database connection already released'));
     pending++;
     const result=tail.then(()=>execute(sql,values));
     tail=result.then(settled,settled);
     return result;
    },
    release(broken=false){
     if(released)return;
     released=true;
     discard=discard||Boolean(broken);
     if(!pending)finish();
    }
   };
   function settled(){pending--;if(!pending&&released)finish();}
  };
  const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }});
}
module.exports={storage,scopedPool,RAW};

'use strict';
// The explicit Bootstrap "Let AI decide" action delegates a bounded decision.
// Shared blocker proposals elsewhere retain their normal review behavior.
async function delegate(service,projectId,body,actor){
 if(!actor)throw Error('Signed-in delegation required');
 const q=(await service.list(projectId)).questions.find(q=>q.id===body.question_id);
 if(!q||q.scope?.system!=='bootstrap'||q.decision_options?.kind!=='decision')throw Error('Bootstrap factual answers cannot be delegated');
 const result=await service.delegate(projectId,body,actor),a=result.answer;
 if(!a){if(result.answerId&&result.delegatedBy===actor)return result;throw Error('Delegated answer identity unavailable');}
 if(!a.complete||a.content.uncertainties?.length||a.content.delegatedBy!==actor)throw Error('Delegated decision requires factual clarification');
 await service.decide(projectId,{action:'approve',reason:'Bounded Bootstrap decision explicitly delegated by '+actor,answers:[{id:a.id,version:a.version,scope:q.scope,reviewed:true}]},actor);
 const publication=await service.publish(projectId,a.id);
 return {answerId:a.id,delegatedBy:actor,publication};
}
module.exports={delegate};

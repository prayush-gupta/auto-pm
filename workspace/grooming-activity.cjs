// Public progress context only: never put prompts, answers or reasoning in labels.
const {safeText}=require('./live-desk-contracts.cjs');
function scope(context,purpose,{stage,document,chunk,chunks,attempt=0}={}){
 const story=context.story||context,id=String(context.work_package_id||story.id||''),type=story._links?.type?.title||context.type||'Work item';
 const phases={story:'Refining criteria and clarification questions',epic:'Refining epic scope',tasks:'Planning implementation tasks',regroom:'Applying clarification answers',evidence:'Reviewing linked evidence',synthesis:'Combining reviewed evidence'};
 const phase=stage||phases[context.regrooming?'regroom':purpose.replace(/^groom\./,'')]||'Refining work package';
 const detail=document?' · '+safeText(document,70)+(chunks?' (part '+chunk+' of '+chunks+')':''):'';
 const item=[safeText(type,30)+(id?' #'+id:''),safeText(context.subject||story.subject,110)].filter(Boolean).join(': ');
 return {label:safeText(phase+(attempt?' · correction '+attempt:'')+detail+' · '+item,200),work_package_id:id||undefined,
  ...(type==='Epic'?{epic_id:id}:{story_id:type==='Task'?undefined:id,epic_id:context.epic?.id?String(context.epic.id):story._links?.parent?.href?.split('/').pop()})};
}
const run=(context,purpose,fn,details)=>require('./live-desk-model.cjs').withActivity(scope(context,purpose,details),fn);
function answerScope({questions,stories}){
 const item=stories.length===1?scope({story:{...stories[0],_links:{type:{title:'Work item'}}}},'story'):{};delete item.story_id;
 const subject=stories.length===1?item.label.split(' · ').slice(1).join(' · '):stories.length+' linked work items: '+stories.map(s=>'#'+s.id+' '+s.subject).join('; ');
 return {...item,label:safeText('Drafting answers to '+questions.length+' clarification question'+(questions.length===1?'':'s')+' · '+subject,200),
  detail:safeText('Selected clarification questions:\n'+questions.map((q,i)=>(i+1)+'. '+safeText(q.question,300)).join('\n'),1800)};
}
const answers=(context,fn)=>require('./live-desk-model.cjs').withActivity(answerScope(context),fn);
module.exports={scope,run,answerScope,answers};

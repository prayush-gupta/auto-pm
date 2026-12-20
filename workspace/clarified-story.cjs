'use strict';
const key=value=>String(value||'').replace(/\[S\d+(?:,\s*S\d+)*\]/g,'').replace(/\s+/g,' ').trim().toLowerCase();
function answer(link){
 if(link.state==='dismissed')return 'Dismissed: '+link.dismissal_reason;
 if(link.answer_content?.response)return link.answer_content.response;
 return 'Already documented: '+(link.evidence||[]).map(e=>e.url).filter(Boolean).join(', ');
}
function entry(link){
 const content=link.answer_content||{};
 return ['- Question: '+link.question,
  '  Answer: '+answer(link).replace(/\r?\n/g,'\n  '),
  ...(content.assumptions?.length?['  Assumptions: '+content.assumptions.join('; ')]:[]),
  ...(content.uncertainties?.length?['  Uncertainties: '+content.uncertainties.join('; ')]:[]),
  '  Reference: '+link.question_id+(link.version?' · answer version '+link.version:'')+(link.receipt?.url?' · '+link.receipt.url:'')].join('\n');
}
function annotate(raw,links){
 // Edit only the generated question section; original requirements stay intact.
 return raw.replace(/(### Open questions\n)([\s\S]*?)(?=\n### |<!-- auto-pm:grooming:end -->|$)/,(_,heading,body)=>{
  const clean=body.replace(/\n<!-- auto-pm:clarification-answer:[a-f0-9-]+:start -->[\s\S]*?<!-- auto-pm:clarification-answer:[a-f0-9-]+:end -->/g,'');
  const updated=clean.replace(/^(- (.+))$/gm,(line,bullet,question)=>{
   const link=links.find(l=>key(l.question)===key(question));
   return link?bullet+'\n<!-- auto-pm:clarification-answer:'+link.question_id+':start -->\n'+entry(link).split('\n').slice(1).join('\n')+'\n<!-- auto-pm:clarification-answer:'+link.question_id+':end -->':line;
  });
  return heading+updated;
 });
}
module.exports={answer,entry,annotate};

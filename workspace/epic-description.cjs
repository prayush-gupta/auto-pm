// Reuse the approved planning text; never generate a second Epic summary.
function text(plan){
 for(const field of ['summary','purpose','outcome'])if(typeof plan?.[field]==='string'&&plan[field].trim())return plan[field].trim();
 throw Error('An approved planning summary is required for the Epic description');
}
const summary=plan=>'## Summary\n\n'+text(plan);
function labelExisting(raw,plan){
 raw=String(raw||'');const approved=text(plan);
 if(/^#{1,3} Summary\s*$/mi.test(raw))return raw;
 if(raw===approved||raw.startsWith(approved+'\n\n'))return '## Summary\n\n'+raw;
 if(!raw.trim())return summary(plan);
 // Preserve summaries changed through grooming or by the owner.
 return raw;
}
module.exports={summary,labelExisting};

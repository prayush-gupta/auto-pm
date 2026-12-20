'use strict';

// Check the provider's proposed controls before sending anything to Penpot.
// No controls are invented or relabelled here.
const normalize=s=>s.trim().replace(/\s+/g,' ').toLowerCase();
const fields=new Set(['field','number','date','time','email','tel','textarea']);
const choices=new Set(['choice','selected']);
const buttons=new Set(['action','secondary']);
const progression=/^(continue|next|proceed|review)\b/i;
const supporting=/^(cancel|back|close|dismiss|reset|clear|help|remove|delete photo|take photo|upload|attach|add (a |another |additional )?(file|image|photo|attachment)|save draft)\b/i;
const submission=/\b(submit|submission)\b/i;
const commit=/^(submit|send|confirm|finish|complete|publish|file)\b/i;
function findings(board){
 const issues=new Set();
 const all=board.sections.flatMap(group=>group.controls);
 const actions=all.filter(c=>c.role==='action');
 const editable=all.some(c=>fields.has(c.role)||choices.has(c.role));
 for(const section of board.sections){
  const options=section.controls.filter(c=>choices.has(c.role));
  if(options.length===1)issues.add('A radio option needs alternatives in the same section. Use a field for an editable value or a summary for a read-only value.');
  if(options.filter(c=>c.role==='selected').length>1)
   issues.add('Select at most one radio option per section. Split independent option groups into separate sections.');
  if(new Set(options.map(c=>normalize(c.label))).size!==options.length)
   issues.add('Give each radio option a distinct label.');
  for(const c of section.controls){
   if(choices.has(c.role)&&c.value.length)
    issues.add('Radio options must have empty values. Keep entered data in fields and read-only data in summaries.');
   if(buttons.has(c.role)&&c.value.length)
    issues.add('Buttons must use a visible label and an empty value.');
  }
 }
 const declared=typeof board.primaryAction==='string'?normalize(board.primaryAction):'';
 const primary=declared?actions.filter(c=>normalize(c.label)===declared):actions;
 const task=board.title+' '+board.subtitle;
 const form=editable||(/\b(form|entry|application form)\b/i.test(board.title)&&!/\b(success|submitted|receipt|history|read.only)\b/i.test(task));
 if((declared&&!primary.length)||(editable&&board.primaryAction!==undefined&&!declared))issues.add('The primaryAction label must match a visible action button exactly.');
 if(form&&!primary.some(c=>!supporting.test(c.label.trim())))
  issues.add('Add a visible primary action to complete the task or advance the form. Auxiliary actions alone cannot finish it.');
 if(form&&submission.test(task)&&!primary.some(c=>commit.test(c.label.trim())||progression.test(c.label.trim())))
  issues.add('A submission form needs a primary Submit, Send or equivalent completion button, or an explicit next step.');
 return [...issues];
}
function check(board,index){
 const issues=findings(board);
 if(!issues.length)return;
 const error=Error('Screen '+(index+1)+' is incomplete. '+issues.join(' '));
 error.code='UX_CONTROL_INVALID';
 throw error;
}
module.exports={check,findings,fields};

'use strict';

const {stableId}=require('../bootstrap/publication.cjs');
const {containsCredential}=require('../guidance-reference.cjs');

// The approved plan owns scope. Consolidation can group these initiatives and
// decompose them, while the original work and its exact prerequisites survive.
function bind(featureId,items,foundation,sections,sourceIds,decisions){
 const find=(sourceId,ids)=>{
  const available=sections.filter(section=>section.sourceId===sourceId);
  const matches=available.filter(section=>ids.some(id=>section.text.includes(JSON.stringify(id))));
  return (matches.length?matches:available.slice(0,1)).map(section=>({sectionId:section.sectionId}));
 };
 const work=item=>{
  const candidates=[...find(sourceIds.plan,[item.id]),...find(sourceIds.requirements,item.requirementIds)];
  const references=[...new Map(candidates.map(ref=>[ref.sectionId,ref])).values()];
  if(!references.length)throw Error('Approved development items require their published Outline source.');
  const approvedDecisions=decisions.filter(decision=>item.decisionIds.includes(decision.id))
   .map(decision=>decision.id+' '+decision.choice.slice(0,300)).filter(text=>!containsCredential(text));
  return {...item,references,approvedDecisions};
 };
 return {
  foundationItems:foundation.map(work),
  epics:items.map(item=>{
   const deliveryItem=work(item);
   return {id:stableId(featureId+':development-item:'+item.id),title:item.title,purpose:item.outcome,scope:[item.outcome],
    exclusions:[],storyGuidance:'Retain the approved development scope and prerequisites during decomposition.',
    references:deliveryItem.references,requirementIds:item.requirementIds,approvedDecisions:deliveryItem.approvedDecisions,
    deliveryItems:[deliveryItem],uncertainty:[]};
  })
 };
}

module.exports={bind};

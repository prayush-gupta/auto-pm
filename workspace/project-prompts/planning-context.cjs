'use strict';
const fs=require('node:fs');
const connectors=require('../intelligence/connectors.cjs');
const {hash}=require('../planning-modes.cjs');
const fail=message=>{throw Object.assign(Error(message),{status:403,code:'PROMPT_ACCESS_DENIED'});};
async function sources(project,actor,{bindingsFile=process.env.AUTO_PM_INTELLIGENCE_BINDINGS_FILE}={}){
 if(!bindingsFile||!actor)fail('Planning prompts require an originating user and verified per-user Outline bindings.');
 const collection=project.content.outlineCollection?.id,bindings=JSON.parse(fs.readFileSync(bindingsFile,'utf8'));
 const rows=Object.values(bindings).filter(b=>b.enabled===true&&b.kind==='outline'&&b.projectId===project.id&&b.aclMode==='native'&&String(b.externalId)===String(collection));
 if(rows.length!==1||!rows[0].nativeUserTokenEnvs?.[actor])fail('The planning actor needs their own verified project Outline binding.');
 const binding=rows[0],source={kind:'outline',external_id:collection};
 if(!await connectors.canDiscover(binding,source,actor))fail('Planning source access was revoked.');
 const approved=require('../reconciliation.cjs').approvedSources(project);
 if(!approved.length)throw Object.assign(Error('Approve project documentation before previewing planning prompts.'),{status:409});
 const result=[];
 for(const item of approved){
  if(!await connectors.canRead(binding,source,item.id,actor))fail('Required approved planning evidence is no longer accessible.');
  const doc=(await connectors.request({...binding,tokenEnv:binding.nativeUserTokenEnvs[actor]},'/api/documents.info',{body:{id:item.id}})).data;
  if(!doc||doc.collectionId!==collection||doc.archivedAt||doc.deletedAt||typeof doc.text!=='string')fail('Planning evidence crosses the authorized collection or is unavailable.');
  if(doc.text!==item.text)throw Object.assign(Error('Published planning evidence changed. Review and approve the current document before running planning.'),{status:409,code:'PROMPT_EVIDENCE_CHANGED'});
  result.push({id:item.id,title:item.title||'',text:doc.text,revision:hash(doc.text),nativeRevision:doc.updatedAt});
 }
 return result.sort((a,b)=>a.id.localeCompare(b.id));
}
const provenance=items=>items.map(s=>({id:s.id,hash:s.revision,revision:s.revision}));
async function preview({project,actor,key}){
 const approved=await sources(project,actor),engine=require('../planning-v2/engine.cjs'),sections=engine.sections(approved,1500),k=key.slice(5),name=project.name;
 const work=require('../planning-v2/work-first.cjs');
 const initiatives=approved.map(s=>({id:s.id,title:s.title||'Approved outcome',purpose:s.text.slice(0,500),scope:[],references:sections.filter(x=>x.sourceId===s.id).map(x=>({sectionId:x.sectionId})),uncertainty:[]}));
 const rows=work.inventory(initiatives,[],'prompt-preview:'+project.id,sections).map(w=>({id:w.id,title:w.title,outcome:w.outcome,foundation:w.foundation,responsibilities:w.responsibilities}));
 let input;
 if(['workDedup','masterStories'].includes(k))input={project:name,work:rows};
 else if(k==='storyDependencies')input={project:name,producers:rows,consumers:rows,forbiddenLinks:rows.map(w=>({producer:w.id,consumer:w.id}))};
 else if(k==='storyCategories')input={project:name,stories:rows,topics:[]};
 else if(k==='stories')input={project:name,epic:{title:project.name,purpose:'Deliver the approved project outcomes.',scope:rows.map(w=>w.outcome),exclusions:[],references:sections.map(s=>({sectionId:s.sectionId})),storyGuidance:'Use only approved source outcomes.',uncertainty:[]},sections:sections.map(({sectionId,text})=>({sectionId,text}))};
 else if(k==='consolidate')input={project:name,epics:initiatives.map(i=>({id:i.id,title:i.title,purpose:i.purpose,scope:[],exclusions:[],references:i.references,storyGuidance:'Use approved scope.',uncertainty:[],storyPlans:[]}))};
 else if(k==='merge')input={project:name,proposals:initiatives.map(i=>({epics:[{title:i.title,purpose:i.purpose,scope:[],exclusions:[],references:i.references,storyGuidance:'Use approved scope.',uncertainty:[]}],uncertainty:[]}))};
 else input={project:name,sections:sections.map(({sectionId,text})=>({sectionId,text}))};
 return {input,sources:provenance(approved),phase:{preview:true}};
}
module.exports={sources,provenance,preview};

'use strict';
const {hash}=require('./project-prompts/catalog.cjs');
const BEGIN='<!-- auto-pm:collected:start -->',END='<!-- auto-pm:collected:end -->';
function strip(text=''){return text.replace(/\n*<!-- auto-pm:collected:start -->[\s\S]*?<!-- auto-pm:collected:end -->/g,'');}
const scope=story=>hash([story.id,story._links?.project?.href,story.subject,strip(require('./grooming-context.cjs').original(story.description?.raw)).split('## Consolidated grooming evidence')[0].trim()]);
function read(story){
 const block=story.description?.raw?.match(/<!-- auto-pm:collected:start -->([\s\S]*?)<!-- auto-pm:collected:end -->/)?.[1];
 if(!block||!/- \[x\] Evidence collected/i.test(block))return null;
 try{const value=JSON.parse(Buffer.from(block.match(/<!-- auto-pm:collected:data:([A-Za-z0-9+/=]+) -->/)[1],'base64').toString('utf8'));return value.version===1&&value.scope===scope(story)&&Array.isArray(value.notes)&&Array.isArray(value.sources)?value:null;}catch{return null;}
}
function render(value){return [BEGIN,'## Collected story evidence','- [x] Evidence collected','Clear the checkbox in the story description to re-collect evidence. While checked, saved findings are reused without verifying source pages.',...value.notes,'<!-- auto-pm:collected:data:'+Buffer.from(JSON.stringify({...value,sources:value.sources.filter(source=>source.kind!=='retained_source')})).toString('base64')+' -->',END].join('\n\n');}
async function save(context,packet){
 if(!context.saveCollectedEvidence)return;
 const value={version:1,scope:scope(context.story),notes:packet.notes,sources:packet.manifest.sources,snapshotKey:packet.manifest.snapshotKey,packetId:packet.manifest.packetId,originalVersion:context.story.lockVersion,savedVersion:context.story.lockVersion+1};
 await context.saveCollectedEvidence(value,strip(context.story.description.raw)+'\n\n'+render(value));
 context.collectedEvidence=value;
}
module.exports={strip,scope,read,render,save};

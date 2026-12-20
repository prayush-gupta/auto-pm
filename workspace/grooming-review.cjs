'use strict';
const {hash}=require('./project-prompts/catalog.cjs');
const BEGIN='<!-- auto-pm:review:start -->',END='<!-- auto-pm:review:end -->';
function strip(text=''){const start=text.indexOf(BEGIN),end=text.indexOf(END);if(start<0)return text;if(end<start)throw Error('Incomplete source review checkpoint');return text.slice(0,start).replace(/\n\n$/,'')+text.slice(end+END.length);}
function read(text=''){const block=text.match(/<!-- auto-pm:review:data:([A-Za-z0-9+/=]+) -->/);if(!block)return null;try{const state=JSON.parse(Buffer.from(block[1],'base64').toString('utf8'));return state.version===1&&Array.isArray(state.sources)&&state.chunks&&typeof state.chunks==='object'?state:null;}catch{return null;}}
const safe=value=>String(value||'').replace(/<!--/g,'&lt;!--');
function render(state){return [BEGIN,'## Grooming source review','- Source review: **'+(state.sources.length&&state.sources.every(source=>source.state==='Complete')?'Complete':'In progress')+'**','- Final grooming validation: **'+(state.validation||'Pending')+'**','Progress is saved after each reviewed source chunk. Completed entries are reused only when their inputs still match.',...state.sources.flatMap(source=>['### '+safe(source.id)+' · '+safe(source.title),'- Status: **'+source.state+'** · '+source.completed+' of '+source.total+' chunks',...(source.facts||[]).map(fact=>'- '+safe(fact))]),'<!-- auto-pm:review:data:'+Buffer.from(JSON.stringify(state)).toString('base64')+' -->',END].join('\n\n');}
function fingerprint(context){return hash(Object.fromEntries(['description','subject','sources','epic','fields','parameters','execution','dependencyCandidates','blockers','approvedArchitecture'].map(key=>[key,context[key]])));}
function create({story,checkCurrent,checkpoints=require('./grooming-checkpoints.cjs').create()}){
 const key=hash(['source-review-v2',story._links?.project?.href,story.id,story.lockVersion]);
 let state={version:2,sources:[],validation:'Pending'};
 const persist=async()=>{await checkCurrent();await checkpoints.put(key,state);};
 return {
  version:()=>story.lockVersion,
  description:()=>'',
  get:key=>checkpoints.get(key),
  async complete(){state.validation='Complete';await persist();},
  async start(pages,inputs){state.sources=pages.map(p=>({id:p.id,title:p.title||p.id,inputHash:hash([p,inputs]),state:'Pending',completed:0,total:0}));await persist();},
  async progress(page,index,total){Object.assign(state.sources.find(s=>s.id===page.id),{state:'In progress',completed:index,total});await persist();},
  async save(chunkKey,output,page,index,total){await checkpoints.put(chunkKey,output);Object.assign(state.sources.find(s=>s.id===page.id),{state:index+1===total?'Complete':'In progress',completed:index+1,total});await persist();},
 };
}
function failureVersion(story,expectedVersion){const state=require('./grooming-collected.cjs').read(story)||read(story.description?.raw);return state?.originalVersion===expectedVersion&&state.savedVersion===story.lockVersion?story.lockVersion:expectedVersion;}
module.exports={strip,read,render,fingerprint,create,failureVersion};

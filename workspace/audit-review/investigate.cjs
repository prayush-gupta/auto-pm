'use strict';
const {hash}=require('../planning-modes.cjs');
const {redact}=require('../intelligence/contracts.cjs');
const {containsCredential}=require('../guidance-reference.cjs');
const {trace}=require('./engine.cjs');
const topics=['usability','business_scenario','simplification','reuse','maintainability','performance','obsolete_functionality','documentation','operating_cost'];
const clean=s=>typeof s==='string'&&!containsCredential(s)&&redact(s)===s?s.trim().slice(0,600):'';
// Only read the immutable, authorized snapshot. Queries are literal tokens, never paths, commands or regular expressions.
function search(run,claim,query){
 const tokens=[...new Set(query.toLowerCase().match(/[a-z0-9_]{3,}/g)||[])].slice(0,8);
 const candidates=[];
 for(const row of run.rows){
  if(row.feature!==claim.feature||row.id===claim.id)continue;
  const text=[row.title,row.path,row.text,row.preview,...(row.symbols||[])].filter(Boolean).join(' ');
  const lower=text.toLowerCase(),matched=tokens.filter(t=>lower.includes(t));
  if(!matched.length)continue;
  const start=Math.max(0,lower.indexOf(matched[0])-150);
  const excerpt=clean(text.slice(start,start+600));
  if(!excerpt)continue;
  candidates.push({id:row.id,revision:row.revision,excerpt,score:matched.length});
 }
 const top=candidates.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,6);
 for(const hit of top){
  hit.links=trace(run.graph,claim.feature+':'+hit.id).filter(e=>e.confirmed&&e.target.startsWith(claim.feature+':')).slice(0,5).map(e=>e.target.slice(claim.feature.length+1));
 }
 return top;
}
function validate(response,hits,mode){
 if(response?.kind==='search'&&clean(response.query))return {query:clean(response.query)};
 const hit=hits.find(x=>x.id===response?.id);
 const quote=clean(response?.quote);
 if(!hit||!quote||quote.length<8||!hit.excerpt.includes(quote))return {};
 const reason=clean(response.reason),action=clean(response.action);
 if(!reason||!action)return {};
 if(mode==='improvement'){
  const benefit=clean(response.benefit),risk=clean(response.risk),alternative=clean(response.alternative);
  if(!topics.includes(response.category)||!benefit||!risk||!alternative)return {};
  return {status:'suggestion',category:response.category,reason,action,benefit,risk,alternative,quote,id:hit.id};
 }
 if(response.kind!=='conflict')return {};
 return {status:'potential',category:'contradiction',reason,action,quote,id:hit.id};
}
async function investigate(run,r,io){
 const query=r.query||r.claim.expected,hits=search(run,r.claim,query);
 if(!hits.length)return true;
 const input={mode:run.mode,claim:r.claim.expected,hits};
 const key=hash(['investigation-1',run.config,run.limits.model,input]);
 let result=run.cache[key];
 if(!result){
  if(run.calls>=run.limits.calls){require('./engine.cjs').pause(run,'Model call budget exhausted');return false;}
  run.calls++;await io.reserve(run);
  const response=await io.investigate(r.claim.feature,input,AbortSignal.timeout(Math.max(1,run.deadline-io.now())));
  run.cache[key]=result=validate(response,hits,run.mode);
 }else run.reused++;
 if(result.query&&!r.query){r.query=result.query;return false;}
 if(result.status){
  const {id,quote,...finding}=result;
  const row=run.rows.find(x=>x.id===id&&x.feature===r.claim.feature);
  if(!r.rows.includes(row)&&!r.rows.some(x=>x.id===id&&x.feature===row.feature))r.rows.push(row);
  Object.assign(r,finding,{reason:finding.reason+' · '+quote});
  run.graph.edges.push({from:r.claim.feature+':'+r.claim.id,to:row.feature+':'+id,confirmed:false,relationship:'model_inference'});
 }
 return true;
}
module.exports={investigate,validate,search,topics};

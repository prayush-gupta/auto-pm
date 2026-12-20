'use strict';
const {collection}=require('../grooming-dependencies.cjs');
const id=(r,key)=>Number(r._links?.[key]?.href?.split('/').pop());
// OpenProject exposes inverse relation names from the opposite endpoint.
function pairs(rows){return rows.flatMap(r=>['blocks','precedes','required'].includes(r.type)?[{from:id(r,'from'),to:id(r,'to'),id:r.id}]:['blocked','follows','requires'].includes(r.type)?[{from:id(r,'to'),to:id(r,'from'),id:r.id}]:[]);}
async function verify(call,edges,{write=false,beforeWrite=async()=>{},afterWrite=async()=>{}}={}){
 const receipts=[];
 for(const edge of edges){
  if(!Number.isSafeInteger(edge.from)||!Number.isSafeInteger(edge.to)||edge.from===edge.to)throw Error('Unresolved native prerequisite identity');
  const path='/api/v3/work_packages/'+edge.from+'/relations';
  let rows=await collection(call,path),matches=pairs(rows).filter(r=>r.from===edge.from&&r.to===edge.to);
  if(write){
   // Reject a conflicting reverse path, including manual relations; retain it.
   const pending=[edge.to],seen=new Set();
   while(pending.length){const next=pending.pop();if(next===edge.from)throw Error('CONFLICT: native prerequisite cycle; preserve manual relations and review the graph');if(seen.has(next))continue;if(seen.size>=1000)throw Error('Native dependency graph exceeds verification limit');seen.add(next);pending.push(...pairs(await collection(call,'/api/v3/work_packages/'+next+'/relations')).filter(r=>r.from===next).map(r=>r.to));}
   if(!matches.length)try{await beforeWrite(edge);await call('POST',path,{type:edge.type||'blocks',...(edge.delay===undefined?{}:{delay:edge.delay}),_links:{to:{href:'/api/v3/work_packages/'+edge.to}}});}catch(error){if(!pairs(await collection(call,path)).some(r=>r.from===edge.from&&r.to===edge.to))throw error;}
   rows=await collection(call,path);matches=pairs(rows).filter(r=>r.from===edge.from&&r.to===edge.to);
  }
  if(edge.type||edge.delay!==undefined){const forward={blocked:'blocks',follows:'precedes',requires:'required'};matches=matches.filter(match=>{const row=rows.find(r=>r.id===match.id);return (forward[row.type]||row.type)===(edge.type||'blocks')&&(edge.delay===undefined||row.delay===edge.delay);});}
  if(!matches.length)throw Error('Missing native prerequisite '+edge.from+' → '+edge.to+'; resume verified plan publication.');
  if(matches.length>1)throw Error('Duplicate native prerequisite '+edge.from+' → '+edge.to+'; reconcile verified plan publication.');
  await afterWrite(edge,matches[0].id);
  receipts.push({...edge,relationId:matches[0].id,verified:true});
 }
 return receipts;
}
function matches(rows,edge){const forward={blocked:'blocks',follows:'precedes',requires:'required'};return pairs(rows).some(pair=>{const row=rows.find(r=>r.id===pair.id);return pair.from===edge.from&&pair.to===edge.to&&(edge.id===undefined||pair.id===edge.id)&&(forward[row.type]||row.type)===(edge.type||'blocks')&&(edge.delay===undefined||row.delay===edge.delay);});}
module.exports={pairs,verify,matches};

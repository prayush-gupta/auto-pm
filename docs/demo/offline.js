(()=>{
'use strict';
const local=fetch.bind(window);
const snapshot=fetch('./snapshot.json',{credentials:'omit',redirect:'error'}).then(r=>r.json());
for(const key of ['localStorage','sessionStorage']){
 const m=new Map();
 Object.defineProperty(window,key,{value:{getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),clear:()=>m.clear(),key:i=>[...m.keys()][i],get length(){return m.size}}});
}
window.EventSource=class extends EventTarget{close(){}};
window.WebSocket=window.XMLHttpRequest=class{constructor(){throw Error('Offline')}};
navigator.sendBeacon=()=>false;
window.open=()=>null;
const safe=a=>a.getAttribute('href')?.startsWith('#')||String(a.href).startsWith(new URL('./design/',location.href).href)||String(a.href).startsWith('blob:');
function guard(e){
 const a=e.target.closest?.('a');
 if(a&&!safe(a))e.preventDefault();
}
for(const t of ['click','auxclick'])addEventListener(t,guard,true);
addEventListener('submit',e=>e.preventDefault(),true);
addEventListener('drop',e=>{if(e.dataTransfer.files.length){e.preventDefault();e.stopImmediatePropagation()}},true);
for(const type of ['click','beforeinput','change','paste'])addEventListener(type,e=>{
 if(e.target.matches?.('input[type=file],input[type=password],input[autocomplete=new-password]')){
  e.preventDefault();e.stopImmediatePropagation();
 }
},true);
const click=HTMLInputElement.prototype.click;
HTMLInputElement.prototype.click=function(){if(this.type!=='file')click.call(this)};
new MutationObserver(()=>{
 for(const el of document.querySelectorAll('input[type=file]:enabled,input[type=password]:enabled,input[autocomplete=new-password]:enabled')){
  el.disabled=true;if(el.type!=='file')el.value='••••••••';
 }
 for(const a of document.querySelectorAll('a[href]:not([href^="#"])'))if(!safe(a))a.removeAttribute('href');
}).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:["disabled","type","href"]});
window.fetch=async(input,init={})=>{
 const u=new URL(input.url||input,location.href);
 const reply=(value,status=200)=>Response.json(value,{status});
 if(u.origin!==location.origin)return reply({},403);
 if(['/iam/panel.html','/integration-manager.html'].includes(u.pathname))return local('.'+u.pathname,{credentials:'omit',redirect:'error'});
 const db=await snapshot;
 const key=u.pathname.replace(/^.*?\/api\//,'');
 if((init.method||input.method||'GET')!=='GET'){
  const deny=()=>reply({error:'Offline'},403);
  if(typeof init.body!=='string')return deny();
  const body=JSON.parse(init.body);
  if(key==='folder-rag/settings'&&!body.action){
   for(const k of Object.keys(db[key]))if(body[k]!=null)db[key][k]=body[k];
   return reply(db[key]);
  }
  if(key.endsWith('/live-desk/auto-mode'))return reply(db[key]={enabled:!!body.enabled});
  if(key==='settings'&&!body.action&&typeof body.title==='string'){
   db.settings.title=db.session.title=body.title.slice(0,80);
   return reply(db.settings);
  }
  if(key==='settings/timeouts'&&body.values){
   db[key].values=Object.fromEntries(db[key].fields.map(({key:k})=>[k,Number(body.values[k])||0]));
   return reply(db[key]);
  }
  if(key==='settings'&&body.action==='runtime'){
   for(const k of ['executionSettings','modelParallelism','chatModel','embedModel','maxResearchCalls','researchCacheTtlDays']){
    if(body.runtime?.[k]!=null)db.settings.runtime[k]=body.runtime[k];
   }
   return reply(db.settings);
  }
  if(key==='features/'+db.features[0].id+'/settings'){
   const f=db[key.slice(0,-9)];
   for(const k of ['agentModels','defaultChatModel','executionSettings','summarizeContext','diagramChecks','topK','storyBudget']){
    if(body[k]!=null)f.content.settings[k]=body[k];
   }
   return reply(f);
  }
  return deny();
 }
 if(key.endsWith('/activity')){
  const before=Number(u.searchParams.get('before')||Infinity);
  return reply((db[key]||[]).filter(r=>r.id<before).slice(0,100));
 }
 if(Object.hasOwn(db,key))return reply(db[key]);
 if(key.endsWith('integrations'))return reply(db['integrations/platform']);
 if(key.endsWith('/bootstrap/candidate')){
  const runs=db[key.replace('/candidate','')];
  return reply(runs.flatMap(r=>r.attempts).find(a=>a.id===u.searchParams.get('attemptId'))||{artifacts:[]});
 }
 if(key.endsWith('/execution-control'))return reply({hasActiveExecution:false});
 if(key.endsWith('/live-desk/history'))return reply({items:[]});
 if(key.endsWith('/live-desk/auto-mode'))return reply({enabled:false});
 if(key==='iam/permissions')return reply({actions:[]});
 if(key==='settings/model-lane')return reply({});
 return reply({});
};
})();

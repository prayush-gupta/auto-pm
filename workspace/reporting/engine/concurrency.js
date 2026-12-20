/* Native API optimistic concurrency, scoped to this iframe's own read versions.
   Does not change chart schemas or authoring components. */
(()=>{window.AutoPMNativeConcurrency=true;const original=window.fetch,versions=new Map();window.fetch=async function(input,init){
 const url=new URL(typeof input==='string'?input:input.url,location.href),method=(init?.method||input?.method||'GET').toUpperCase(),key=url.pathname.replace(/\/$/,'');
 const resource=/\/api\/v1\/(chart|dashboard)\/\d+$/.test(key);
 if(resource&&['PUT','DELETE'].includes(method)){
  if(!versions.has(key))throw Error('Reload this chart before saving');
  const headers=new Headers(init?.headers||input?.headers);if(versions.has(key))headers.set('If-Match',versions.get(key));init={...init,headers};
 }
 const response=await original.call(this,input,init);
 if(resource&&response.ok&&response.headers.get('X-AutoPM-Revision'))versions.set(key,response.headers.get('X-AutoPM-Revision'));
 return response;
 };
const chart=new URL(location.href).searchParams.get('slice_id');if(/^\d+$/.test(chart||'')){const prefix=location.pathname.split('/superset/')[0];void window.fetch(prefix+'/api/v1/chart/'+chart);}
const dashboard=location.pathname.match(/\/superset\/dashboard\/(\d+)/);
if(dashboard){const prefix=location.pathname.split('/superset/')[0];void window.fetch(prefix+'/api/v1/dashboard/'+dashboard[1]);}
})();
/* Keep native creation/editing in Auto-PM's embedded frame. */
(()=>{const prefix=location.pathname.match(/^(.+\/reports\/engine)(?:\/|$)/)?.[1]||'';
const internal=url=>{try{const target=new URL(url,location.href);return target.origin===location.origin&&target.pathname.startsWith(prefix+'/');}catch{return false;}};
window.open=function(url){if(internal(url)){location.assign(new URL(url,location.href));return window;}return null;};
new MutationObserver(()=>{for(const anchor of document.querySelectorAll('a[target="_blank"]'))if(internal(anchor.href))anchor.removeAttribute('target');}).observe(document.documentElement,{childList:true,subtree:true});
})();

'use strict';
const {createHash}=require('node:crypto');
const {readScreens,simulate}=require('./simulation.cjs');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function preview(p,revision){
 const run=p.content.documentation;
 if(!run.prototypes?.length||revision!==run.artifacts['ux/package'].length)return;
 const info=require('./prototype.cjs').status(p);
 const key=require('./penpot-design.cjs').status(p).key;
 const meta=info.versions.findLast(v=>!v.archived&&v.designKey===key);
 if(!meta)return;
 const version=run.prototypes.find(v=>v.id===meta.id);
 if(digest(version.source)!==meta.build)throw Error('Prototype build changed before publication.');
 // Only export data for the platform simulator. Never execute generated source.
 const screens=readScreens(version.source);
 if(!screens?.length)return;
 return {screens,build:meta.build,stale:meta.stale};
}

async function images(db,p,revision){
 const run=p.content.documentation,inventory=run.uxVisualVersions?.[revision]||[];
 const pins=new Set(run.uxBundleVersions?.[revision]);
 const output=[];
 for(const {bundleHash,path,title,kind} of inventory){
  const record=p.content.uxDelivery?.bundles?.[bundleHash];
  if(!pins.has(bundleHash)||record?.bundleHash!==bundleHash)throw Error('Missing approved UX revision.');
  const bundle=await require('../design-references/store.cjs').resolve(db,p,null,record,false);
  const bytes=bundle.files.get(path);
  if(!bytes?.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))throw Error('The saved design is not a PNG.');
  output.push({title,kind,bytes});
 }
 return output;
}

// Runs offline. All project strings go through textContent or value.
function viewer({screens,stale,designs},transition){
 const el=(parent,tag,text)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  parent.append(node);return node;
 };
 const bar=document.querySelector('header'),main=document.querySelector('main');
 const button=(parent,label,fn)=>{const b=el(parent,'button',label);b.onclick=fn;return b};
 const select=(label,items,fn)=>{
  const box=el(bar,'label',label),s=el(box,'select');
  for(const name of items)el(s,'option',name);
  s.onchange=fn;return s;
 };
 let state,inputs=[];
 const roles=[...new Set(screens.map(s=>s.role))];
 const role=select('Audience',roles,()=>render('reset'));
 const mode=select('Scenario',['Normal','Loading','Empty','Error'],()=>render('reset'));
 button(bar,'Restart',()=>render('reset'));
 function render(action){
  const fields=Object.create(null);
  for(const input of inputs)if(input.type!=='radio'||input.checked)fields[input.name]=input.value;
  const result=transition({role:role.value,scenario:mode.value,action,state,fields},screens);
  state=result.state;inputs=[];main.replaceChildren();
  el(main,'small',stale?'Unverified preview · Source documents or designs have changed':'Unverified preview · Simulated data');
  el(main,'h1',result.title);
  for(const {heading,controls} of result.sections){
   const group=el(main,'section');el(group,'h2',heading);
   for(const c of controls){
    if(['action','secondary'].includes(c.role)){
     button(group,c.label,()=>render(c.label)).className=c.role;
    }else if(['notice','summary'].includes(c.role)){
     const row=el(group,'p');el(row,'strong',c.label);el(row,'span',c.value);
    }else{
     const label=el(group,'label',c.label);
     const input=el(label,c.role==='textarea'?'textarea':'input');
     if(['choice','selected'].includes(c.role)){
      input.type='radio';input.name=heading;input.value=c.label;input.checked=c.role==='selected';
     }else{
      if(['number','email','date','time','tel'].includes(c.role))input.type=c.role;
      input.name=c.label;input.value=c.value||'';input.autocomplete='off';
     }
     inputs.push(input);
    }
   }
  }
  window.scrollTo(0,0);
 }
 if(designs.length){
  const kinds=[...new Set(designs.map(d=>d.kind))];
  const gallery=select('Designs',['Choose a gallery',...kinds],()=>{
   if(!gallery.selectedIndex)return render('reset');
   main.replaceChildren();
   for(const d of designs.filter(d=>d.kind===gallery.value)){
    el(main,'h2',d.title);const image=el(main,'img');image.alt=d.title;image.src=d.url;
   }
   window.scrollTo(0,0);
  });
 }
 if(screens.length)render('reset');
}
function html(prototype,images=[]){
 const designs=images.map(({title,kind,bytes})=>({title,kind,url:'data:image/png;base64,'+bytes.toString('base64')}));
 const json=JSON.stringify({...prototype,designs}).replaceAll('<','\\u003c');
 return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'">'+
  '<title>Interactive prototype · Auto-PM</title><style>body{margin:0;background:#f2f6f5;color:#142f32;font:16px/1.5 system-ui}header{background:#123d3c;color:white;display:flex;align-items:end;flex-wrap:wrap;justify-content:center;gap:12px;padding:16px}main{max-width:900px;margin:auto;padding:24px}section{padding:18px;background:white;border-radius:16px;margin:12px 0}h2{font-size:18px}button,input,textarea,select{border:1px solid #b5ceca;background:white;color:#174e49;border-radius:8px;font:inherit;padding:9px;max-width:100%;margin:4px;box-sizing:border-box}button{cursor:pointer}button:hover,.action{background:#086052;color:white}label,span{display:block}select,input:not([type=radio]),textarea{display:block;width:100%;margin-left:0}img{max-width:100%;background:white}small{color:#825119}</style>'+
  '<header></header><main></main><script>('+viewer.toString()+')(JSON.parse('+JSON.stringify(json)+'),'+simulate.toString()+')</script>';
}
// Serve only the inspected simulation data, never the generated source.
function player(p,build){
 const run=p.content.documentation;
 if(p.content.archived||!run?.prototypes?.length||!/^[a-f0-9]{64}$/.test(build))return;
 const meta=require('./prototype.cjs').status(p).versions.findLast(v=>!v.archived&&v.build===build);
 if(!meta)return;
 const version=run.prototypes.find(v=>v.id===meta.id);
 if(digest(version.source)!==build)return;
 const screens=readScreens(version.source);
 if(screens?.length)return html({screens,stale:meta.stale,build});
}
module.exports={preview,images,html,digest,player};

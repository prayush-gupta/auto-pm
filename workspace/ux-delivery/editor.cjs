'use strict';
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {UUID}=require('../design-references/bundle.cjs');
const root='/run/autopm-editor';
const enabled=()=>require('node:fs').existsSync(root);
async function acquire(p,reset=false){
 const project=p.parent_project_id??p.projectId??p.id;
 if(!UUID.test(project)||!UUID.test(p.id))throw Error('Missing design ownership.');
 const signal=require('../project-control.cjs').signal();
 const path=root+'/'+randomUUID(),expires=Date.now()+240000;
 try{
  await fs.writeFile(path+'.tmp',JSON.stringify({project,feature:p.id,reset,expires:expires/1000}),{flag:'wx'});
  await fs.rename(path+'.tmp',path+'.request');
  while(Date.now()<expires){
   await delay(350,null,{signal});
   let raw;
   try{raw=await fs.readFile(path+'.response','utf8');}
   catch(e){if(e.code==='ENOENT')continue;throw e;}
   const {fileId,pageId,teamId,sessionId}=JSON.parse(raw);
   if(![fileId,pageId,teamId].every(v=>UUID.test(v))||!/^[-_A-Za-z0-9]{1,128}$/.test(sessionId??''))break;
   const previous=p.content.managedDesign;
   if(previous&&['fileId','pageId','teamId'].some(k=>previous[k]!==({fileId,pageId,teamId})[k]))
    throw Error('The saved design destination changed. Ask an administrator to restore it before resuming.');
   p.content.managedDesign={fileId,pageId,teamId};
   return {fileId,pageId,teamId,sessionId,localMcp:true,version:'2.20.0'};
  }
  throw Error('Design editor unavailable. Resume in a moment or ask an administrator to check the editor service.');
 }finally{
  await Promise.all(['tmp','request','response'].map(ext=>fs.unlink(path+'.'+ext).catch(()=>{})));
 }
}
module.exports={enabled,acquire};

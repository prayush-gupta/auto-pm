// Cancellation context only; existing project locks and lifecycle tables own work.
const {AsyncLocalStorage}=require('node:async_hooks');
const context=new AsyncLocalStorage(),active=new Map(),stopping=new Map();
let admission=async()=>null;
function configureAdmission(reader){admission=reader;}
const cancelled=()=>Object.assign(Error('Project execution stopped by the user. Saved progress is retained.'),{code:'PROJECT_EXECUTION_STOPPED'});
function signal(other){const own=context.getStore()?.controller.signal;return own&&other?AbortSignal.any([own,other]):own||other;}
function check(){signal()?.throwIfAborted();}
function withSignal(other,fn){return context.run({...context.getStore(),controller:{signal:signal(other)}},fn);}
async function run(project,fn,{admitted=false}={}){
 if(context.getStore()?.project===project){check();return fn();}
 if(stopping.has(project))throw cancelled();
 if(!admitted){const state=await admission(project);if(['paused','aborted'].includes(state))throw Object.assign(Error(state==='paused'?'Project scheduling is paused. Resume from Live Execution.':'Project execution was aborted. Resume a saved stage from Live Execution.'),{code:'PROJECT_EXECUTION_HELD'});}
 if(stopping.has(project))throw cancelled();
 let done;const entry={project,controller:new AbortController(),finished:new Promise(resolve=>{done=resolve;})};
 if(!active.has(project))active.set(project,new Set());active.get(project).add(entry);
 try{return await context.run(entry,fn);}
 finally{active.get(project)?.delete(entry);if(!active.get(project)?.size)active.delete(project);done();}
}
function status(project){return {active:active.get(project)?.size||0,stopping:stopping.has(project)};}
async function stop(project,cleanup=async()=>({})){
 if(stopping.has(project))return stopping.get(project);
 // Defer cleanup until the gate is installed, fencing new project admissions.
 const task=Promise.resolve().then(async()=>{
  const entries=[...(active.get(project)||[])];
  for(const entry of entries)entry.controller.abort(cancelled());
  return {requested:entries.length,...await cleanup()};
 });
 stopping.set(project,task);
 try{return await task;}finally{stopping.delete(project);}
}
async function drain(project){await Promise.all([...(active.get(project)||[])].map(entry=>entry.finished));}
function withoutCancellation(fn){return context.run(undefined,fn);}
module.exports={currentFeature:()=>context.getStore()?.project,configureAdmission,run,stop,status,signal,check,withSignal,withoutCancellation,drain};

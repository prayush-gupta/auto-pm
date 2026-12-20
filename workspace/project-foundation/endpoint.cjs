'use strict';
const runtime=require('./runtime.cjs');
const {create}=require('./service.cjs');
const {check}=require('./revision.cjs');

// Each discovery request owns its own snapshot. Only the existing authenticated
// manager handler can save it. No transaction remains open during inference.
function endpoint({pool,load,analyse=runtime.analyse,runner,transport,outline,repositoryState}){
 const manager=create({pool,load});
 return async function handle(context,method,path,body={}){
  const target=/^\/api\/projects\/([a-f0-9-]{36})\/foundation$/i.exec(path);
  if(target&&method==='POST'&&require('./execution.cjs').actions.includes(body.action)){
   return require('./execution.cjs').command({pool,load,id:target[1].toLowerCase(),context,body,transport,outline,repositoryState});
  }
  if(target&&method==='POST'&&body.action==='refreshEvidence'){
   return require('./observations.cjs').refresh({pool,load,context,id:target[1].toLowerCase(),body});
  }
  if(target&&method==='POST'&&body.action==='publishWork'){
   return require('./publish.cjs').publishWork({pool,load,context,transport,id:target[1].toLowerCase(),body});
  }
  if(!target||method!=='POST'||!['discover','approveDiscovery'].includes(body.action))return manager(context,method,path,body);
  const view=await manager(context,'GET',path);
  check(view&&view.version===body.version&&!view.archived&&!view.state.head&&!view.state.migrationPending&&!view.state.drafts.length,'Reload the current Project before discovery');
  const id=path.split('/')[3].toLowerCase();
  const {rows:[project]}=await pool.query('SELECT name,workspace_id FROM pm_workspace.projects WHERE id=$1 AND archived_at IS NULL',[id]);
  check(project,'Project unavailable');
  const input=await runtime.inputs(pool,id);
  check(input.repositories.length||input.sources.length,'Connect an existing repository or indexed document first');
  const verify=async report=>{
   check(report?.inputStamp===input.stamp&&report.pins?.every(p=>input.repositories.includes(p.repository))!==false,
    'Discovery sources changed. Analyse again.');
   await require('./discovery.cjs').assertCurrent(report,runner||require('../bootstrap/engine.cjs').runner);
  };
  if(body.action==='approveDiscovery'){
   check(body.digest===view.discoveryDigest,'Stale discovery');
   await verify(view.state.discovery);
   return manager(context,method,path,body);
  }
  const checkpoint=require('./checkpoints.cjs').open({id,workspaceId:project.workspace_id,version:view.version,
   stamp:input.stamp,model:require('../runtime.cjs').current().chatModel});
  const report=await analyse({context,id,name:project.name,workspaceId:project.workspace_id,input,checkpoint});
  await verify(report);
  const save=create({pool,load,analyse:async(db,parent)=>{
   check(parent===id&&(await runtime.inputs(db,parent)).stamp===input.stamp,'Source ownership changed. Analyse again.');
   return report;
  }});
  return save(context,method,path,body);
 };
}
module.exports={endpoint};

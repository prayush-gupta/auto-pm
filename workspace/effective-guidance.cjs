'use strict';

const {referenceUrl, containsCredential} = require('./guidance-reference.cjs');

// Call only with the authorized parent detail and its Feature. Never pass settings or transcripts.
function effectiveGuidance({project,feature,localDetail='',budget=4000}){
 if(!project?.projectId||!feature?.featureId||feature.projectId!==project.projectId||
    (feature.workspaceId&&feature.workspaceId!==project.workspaceId))throw Error('Guidance scope mismatch');
 if(!Number.isSafeInteger(budget)||budget<0)throw Error('Invalid guidance budget');
 const clean=value=>{
  if(typeof value!=='string'||/-----BEGIN [^-]*PRIVATE KEY-----/i.test(value))return '';
  // Security terminology is useful guidance; reject credential values, not words
  // such as "password hashing" or "design tokens".
  return value.split('\n').filter(line=>!containsCredential(line)).join('\n').trim();
 };
 const describe=(g,context)=>{
  const lines=[['context',context],...['objectives','scope','architecture','design','documentation','code']
   .map(k=>[k,g?.[k]])].map(([key,value])=>{
    const text=clean(value);
    return text?key+': '+text:'';
   }).filter(Boolean);
  for(const link of Array.isArray(g?.links)?g.links.slice(0,20):[]){
   const url=referenceUrl(link?.url),label=clean(link?.label).slice(0,160);
   if(url&&label)lines.push('Reference: '+label+' '+url);
  }
  return lines.join('\n');
 };
 const defaults=project.workspaceGuidance?.guidance;
 const local=describe(project.guidance,project.description);
 const preference=project.guidance?.preferLocal===true
  ? 'Prefer supplied Project guidance when it conflicts with Workspace defaults. Feature requirements still apply.\n'
  : '';
 // Equal source reservations keep long defaults from displacing local detail.
 const sources=[['Workspace defaults',describe(defaults,defaults?.context)],
  ['Project guidance',preference+local],['Feature detail',clean(localDetail)]];
 const limit=Math.max(0,Math.floor((budget-4)/sources.length));
 const sections=sources.map(([source,value])=>{
  const line=source+':\n'+(value||'Not provided');
  return line.length<=limit?line:limit?line.slice(0,limit-1)+'…':'';
 });
 return {projectId:project.projectId,featureId:feature.featureId,text:sections.filter(Boolean).join('\n\n')};
}
// The caller supplies a Feature already admitted by its normal access path.
// Reread the exact relation under the caller's RLS scope; never load a parent by
// a client-supplied Project ID alone. No settings/credential columns are selected.
async function loadGuidance(db,feature,{budget=4000,localDetail=''}={}){
 if(!feature?.id)throw Error('Authorized Feature required for guidance');
 if(!feature.parent_project_id)return null;
 const {rows:[row]}=await db.query(`SELECT f.id AS "featureId",f.parent_project_id AS "projectId",f.workspace_id AS "workspaceId",
  p.description,p.guidance,w.guidance AS workspace_guidance
  FROM pm_workspace.features f JOIN pm_workspace.projects p
  ON p.id=f.parent_project_id AND p.workspace_id=f.workspace_id
  LEFT JOIN pm_workspace.workspace_guidance w ON w.workspace_id=f.workspace_id
  WHERE f.id=$1 AND f.parent_project_id=$2`,[feature.id,feature.parent_project_id]);
 if(!row)throw Object.assign(Error('Feature guidance scope unavailable'),{status:403});
 return effectiveGuidance({project:{projectId:row.projectId,workspaceId:row.workspaceId,guidance:row.guidance,description:row.description,
  workspaceGuidance:{guidance:row.workspace_guidance}},feature:row,localDetail,budget});
}
module.exports={effectiveGuidance,loadGuidance};

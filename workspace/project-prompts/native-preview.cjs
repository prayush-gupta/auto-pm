'use strict';
const fs=require('node:fs');
const connectors=require('../intelligence/connectors.cjs');
async function collectPreview({db,project,actor,key,workPackageId,trackerProjectId,bindingsFile=process.env.AUTO_PM_INTELLIGENCE_BINDINGS_FILE,collectContext=require('../grooming-context.cjs').collect}){
 if(!Number.isSafeInteger(workPackageId)||workPackageId<1)throw Object.assign(Error('Choose a project work-package ID for the authorized preview.'),{status:400});
 if(!bindingsFile)throw Object.assign(Error('Configure verified per-user native source bindings before testing project prompts. Service credentials are not used for previews.'),{status:403});
 const bindings=JSON.parse(fs.readFileSync(bindingsFile,'utf8'));
 const trackerId=Number(trackerProjectId??(project.content.openProject?.id||project.content.settings?.openProjectId)),collection=project.content.outlineCollection?.id;
 const match=kind=>{const rows=Object.values(bindings).filter(b=>b.enabled===true&&b.kind===kind&&b.projectId===project.id&&b.aclMode==='native'&&String(b.externalId)===String(kind==='openproject'?trackerId:collection));if(rows.length!==1||!rows[0].nativeUserTokenEnvs?.[actor])throw Object.assign(Error('The designated tester needs a verified '+kind+' user binding for this project.'),{status:403});return rows[0];};
 const trackerBinding=match('openproject'),outlineBinding=key==='groom.regroom'?null:match('outline');
 const trackerSource={kind:'openproject',external_id:String(trackerId)},outlineSource={kind:'outline',external_id:collection};
 if(!await connectors.canRead(trackerBinding,trackerSource,workPackageId,actor)||(outlineBinding&&!await connectors.canDiscover(outlineBinding,outlineSource,actor)))throw Object.assign(Error('The tester cannot currently read the selected work package and project evidence.'),{status:403});
 const userBinding=b=>({...b,tokenEnv:b.nativeUserTokenEnvs[actor]});
 const tracker=async(method,route)=>{
  if(method!=='GET')throw Error('Prompt previews cannot modify tracker data.');
  const value=await connectors.request(userBinding(trackerBinding),route);
  if(value._links?.project?.href&&Number(value._links.project.href.split('/').pop())!==trackerId)throw Object.assign(Error('Tracker evidence crosses project boundaries.'),{status:403});return value;
 };
 if(key==='groom.regroom'){const story=await tracker('GET','/api/v3/work_packages/'+workPackageId);require('../regrooming.cjs').evidence(story);return {story};}
 const outline=async(action,input)=>{
  if(action!=='documents.info')throw Error('Only evidence reads are allowed in prompt previews.');
  const doc=(await connectors.request(userBinding(outlineBinding),'/api/documents.info',{body:input})).data;
  if(!doc||doc.collectionId!==collection||doc.deletedAt||doc.archivedAt)throw Object.assign(Error('Linked source is outside the tester’s authorized project collection.'),{status:403});return doc;
 };
 let context=await collectContext({db,workPackageId,projectId:trackerId,expectedType:key==='groom.epic'?'Epic':'User Story',purpose:key==='groom.tasks'?'tasks':'story',tracker,outline});
 if(key==='groom.story'&&require('../context-pipeline/bridge.cjs').enabled(context))context=await require('../context-pipeline/bridge.cjs').prepare(context,{outline,tracker,nativePreview:true});
 if(key==='groom.epic')context.children=await require('../grooming-epic.cjs').children(tracker,context.story,trackerId,db);
 if(key==='groom.tasks'){context.criteria=require('../grooming-tasks.cjs').criteria(context.story.description.raw);context.blockers=require('../grooming-tasks.cjs').questions(context.story.description.raw);}
 if(key.startsWith('runner.')){context.executionTasks=await require('../grooming-tasks.cjs').snapshot({tracker,workPackageId,projectId:trackerId,collectContext:async()=>context});context.criteria=context.executionTasks.criteria;}
 return context;
}
async function featurePreview(pool,args){
 const {project,key,workPackageId}=args;
 if(key.startsWith('plan.')){
  const context=await require('./planning-context.cjs').preview(args);
  const sharedGuidance=await require('../effective-guidance.cjs').loadGuidance(pool,project);
  return sharedGuidance?{...context,sharedGuidance}:context;
 }
 let trackerProjectId;
 if(project.parent_project_id&&Number.isSafeInteger(workPackageId)&&workPackageId>0){
  const scope=require('../feature-tracker-scope.cjs');
  const binding=await scope.parentBinding(pool,project.id);
  if(!binding||!(await scope.ownedIds(pool,project.id)).includes(workPackageId))
   throw Object.assign(Error('Choose a work package owned by this Feature.'),{status:403});
  trackerProjectId=binding.trackerProjectId;
 }
 const context=await module.exports.collectPreview({...args,trackerProjectId,db:project.parent_project_id?pool:undefined});
 if(key!=='groom.story'||context.regrooming)return context;
 const sharedGuidance=await require('../effective-guidance.cjs').loadGuidance(pool,project);
 return sharedGuidance?{...context,sharedGuidance}:context;
}
module.exports={collectPreview,featurePreview};

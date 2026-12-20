'use strict';
const {digest,check}=require('./revision.cjs');
const {collection,baseline}=require('../planning-v2/publication.cjs');

// A Project work identity is stable across retries. Never take a destination,
// task body, marker or Feature override from the request.
function intent(id,row,workId,bindingRevision){
 const destination=Number(row.tracker_project_id);
 check(Number.isSafeInteger(destination)&&destination>0,'Set the Project default OpenProject destination before publishing');
 check(!row.archived_at&&row.binding_revision===bindingRevision,'Project destination changed. Reload before publishing.');
 const work=row.state.work.find(w=>w.id===workId&&w.projectId===id);
 check(work&&!row.state.migrationPending&&work.revision<=row.state.head,'Unknown Project work');
 check(work.status==='pending'&&!work.evidence,'Implementation already started');
 const marker='Auto-PM Project Foundation: '+digest({id,workId});
 const text=[marker,'Foundation v'+work.revision,work.implementation,'Regression tests',work.tests,
  ...(work.affected?.length?['Regression coverage for affected Features',...work.affected]:[]),
  'Dependencies',...(work.dependencies||[])].join('\n\n');
 const subject=('Foundation · '+work.key).slice(0,240);
 const pin={projectId:id,workId,destination,bindingRevision,marker,text,subject};
 if(work.publication)check(work.publication.digest===digest(pin),'Reconcile previous publication before changing the destination or work');
 return pin;
}
function locate(rows,pin){
 const matches=rows.filter(row=>row.description?.raw?.split(/\r?\n/).includes(pin.marker));
 check(matches.length<=1,'Conflicting Project work markers. Reconcile publication.');
 return matches[0];
}
function verify(row,pin,type){
 const current=baseline(row);
 check(Number.isSafeInteger(current.id)&&current.id>0&&current.project===pin.destination&&
  current.description===pin.text&&current.subject===pin.subject&&current.type===type,
  'Tracker ownership or work content changed. Reconcile publication.');
 return {trackerId:current.id,destination:pin.destination,bindingRevision:pin.bindingRevision,
  digest:digest(pin),type,lockVersion:row.lockVersion};
}
async function publish(pin,previous,call,reserve){
 const root='/api/v3/projects/'+pin.destination;
 const project=await call('GET',root);
 check(project.id===pin.destination&&project.active!==false,'Project destination unavailable');
 const types=await collection(call,root+'/types');
 const matches=types.filter(t=>t.name.toLowerCase()==='task');
 check(matches.length===1,'Enable the Task work package type for the Project');
 const type=matches[0].id;
 const inventory=await collection(call,root+'/work_packages?pageSize=100&filters='+encodeURIComponent(JSON.stringify([{status:{operator:'*',values:[]}}])));
 let row=locate(inventory,pin);
 if(previous?.trackerId)check(row?.id===previous.trackerId,'Reconcile tracker ownership and the original Project marker.');
 if(!row){
  check(!previous,'A delivery attempt is unresolved. Reconcile its receipt before retrying.');
  await reserve({digest:digest(pin),destination:pin.destination,bindingRevision:pin.bindingRevision});
  row=await call('POST','/api/v3/work_packages',{subject:pin.subject,description:{format:'markdown',raw:pin.text},
   _links:{project:{href:root},type:{href:'/api/v3/types/'+type}}});
 }else check(previous,'Unclaimed tracker marker. Reconcile ownership first.');
 check(Number.isSafeInteger(row.id)&&row.id>0,'Missing tracker receipt');
 const receipt=verify(await call('GET','/api/v3/work_packages/'+row.id),pin,type);
 check(receipt.trackerId===row.id,'Tracker receipt identity mismatch');
 return receipt;
}
module.exports={intent,publish,verify};

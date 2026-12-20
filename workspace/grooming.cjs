function eventKey(event){
  return String(event.work_package_id)+':'+String(event.lock_version);
}

function dispatchOnce(store,event){
  if(!Number.isInteger(event.work_package_id)||!Number.isInteger(event.lock_version)){
    throw Error('Tracker revision identity is required.');
  }
  const key=eventKey(event);
  store.claims??={};
  if(store.claims[key])return {acquired:false,...store.claims[key],key};
  const claim={run_id:'groom_'+key.replace(':','-'),attempt:1,state:'started',job:null};
  store.claims[key]=claim;
  return {acquired:true,...claim,key};
}

function authorizeDevelop(store,event,jobId){
  const claim=dispatchOnce(store,event);
  const row=store.claims[claim.key];
  if(row.job&&row.job!==jobId)throw Error('Development job already authorized for this revision.');
  if(row.job)return {acquired:false,...row,key:claim.key};
  row.job=jobId;
  return {acquired:true,...row,key:claim.key};
}

module.exports={dispatchOnce,authorizeDevelop,eventKey};

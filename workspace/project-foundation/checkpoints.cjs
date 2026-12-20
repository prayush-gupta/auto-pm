'use strict';
const checkpoints=require('../grooming-checkpoints.cjs');
const {digest}=require('./revision.cjs');
function open({id,workspaceId,version,stamp,model},storage=checkpoints.create()){
 const scope=digest({purpose:'project-foundation-discovery-v1',id,workspaceId,version,stamp,model});
 const key=batch=>checkpoints.key('foundation-discovery',[scope,batch]);
 const status=key('progress');
 return {
  get:batch=>storage.get(key(batch)),
  put:(batch,result)=>storage.put(key(batch),result),
  progress:({completed,total,fingerprint})=>storage.put(status,{completed,total,fingerprint}),
  status:()=>storage.get(status)
 };
}
module.exports={open};

'use strict';

function publicOrigins(env=process.env){
 function origin(value){
  if(!URL.canParse(value))return null;
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)return null;
  return u.origin;
 }
 return {outline:origin(env.OUTLINE_PUBLIC_URL),openproject:origin(env.OPENPROJECT_PUBLIC_URL)};
}

// Native receipts can contain private Docker hosts. Only keep the resource path.
function resource(provider,value,env){
 const base=publicOrigins(env)[provider];
 if(!base||typeof value!=='string'||!URL.canParse(value,base))return null;
 const url=new URL(value,base);
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return null;
 const path=url.pathname;
 if(provider==='outline'?!/^\/doc\/[^/]+$/.test(path):!/^\/(projects|work_packages)\/[^/]+$/.test(path))return null;
 return base+path;
}
function documentLink(value,label){
 const url=resource('outline',value);
 return url?'['+label+']('+url+')':label;
}
module.exports=Object.assign(publicOrigins,{resource,documentLink});

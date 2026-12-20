'use strict';
const policy=require('./timeout-policy.cjs');
function installFetch(){
 const {Agent,Pool,setGlobalDispatcher}=require('undici');
 const agent=new Agent({factory:(origin,options)=>new Pool(origin,{...options,connectTimeout:policy.value('network.fetchConnect'),headersTimeout:0,bodyTimeout:0})}).compose(dispatch=>(options,handler)=>dispatch({...options,headersTimeout:policy.value('network.fetchHeaders'),bodyTimeout:policy.value('network.fetchBody')},handler));
 setGlobalDispatcher(agent);
 return agent;
}
function watchServer(server){
 const apply=()=>{const values=policy.serverOptions();for(const key of ['requestTimeout','headersTimeout','keepAliveTimeout','timeout'])server[key]=values[key];};
 apply();const timer=setInterval(apply,1000);timer.unref();server.once('close',()=>clearInterval(timer));return server;
}
module.exports={installFetch,watchServer};

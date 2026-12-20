'use strict';
const serverOptions=require('./timeout-policy.cjs').serverOptions();
async function input(req,limit=120000,timeoutMs=30000){
  if(req.iamBody!==undefined)return req.iamBody;
  const chunks=[];let bytes=0;
  const expired=Object.assign(Error('Request body deadline exceeded'),{code:'REQUEST_TIMEOUT',status:408});
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>2147483647)throw Error('Request body duration must be a positive supported timer value');
  const configured=require('./timeout-policy.cjs').get('workspace.request-bounds.deadline.1');
  const timer=configured===null?undefined:setTimeout(()=>req.destroy(expired),Math.min(timeoutMs,configured));
  timer?.unref();
  try{
    for await(const chunk of req){
      bytes+=chunk.length;
      if(bytes>limit)throw Object.assign(Error('Request exceeds size limit'),{status:413});
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString()||'{}');
  }finally{clearTimeout(timer);}
}
module.exports={serverOptions,input};

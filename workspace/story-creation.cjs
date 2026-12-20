const {signature}=require('./incremental-planning.cjs');

function storyCreatePayload({projectId,epicId,storyTypeId,plan,item,approval}){
  if(!['pending','blocked','creating'].includes(item.state)||approval?.planId!==plan.id||
    approval?.key!==item.key||approval?.itemHash!==signature(item)||plan.status!=='approved')
    throw Error('A current approval for the exact story is required');
  if(item.state==='blocked'&&!approval.blockedOverride)throw Error('Blocked story requires an approved override');
  if(![projectId,epicId,storyTypeId].every(id=>Number.isSafeInteger(id)&&id>0)||
    typeof item.key!=='string'||!/^\d+-S\d{3,}$/.test(item.key)||!item.key.startsWith(epicId+'-S'))
    throw Error('Invalid tracker destination or story key');
  const marker='auto-pm-key:'+item.key;
  const override=approval.blockedOverride?'\n\nApproved readiness override: '+approval.reason:'';
  return {projectId,parentId:epicId,typeId:storyTypeId,subject:item.title,
    description:item.statement+override+'\n\n'+marker,marker};
}

// The caller must acquire a fenced sending claim that verifies the current mode,
// approval and immutable payload. Confirmation commits the receipt and outbox together.
async function executeStoryCreate(claim,{findByMarker,create,confirm}){
  const {payload,token,state}=claim;
  if(!token||!['sending','uncertain'].includes(state))throw Error('A claimed story intent is required');
  const matches=await findByMarker(payload);
  if(matches.length>1)throw Error('Multiple tracker work packages match the story intent');
  const existing=matches[0];
  if(!existing&&state==='uncertain')return {status:'reconciliation_required'};
  const receipt=existing??await create(payload);
  if(!Number.isSafeInteger(receipt?.id)||receipt.id<1||
    receipt.projectId!==payload.projectId||receipt.parentId!==payload.parentId||receipt.typeId!==payload.typeId||
    !String(receipt.description??'').split(/\r?\n/).some(line=>line.trim()===payload.marker))
    throw Error('Tracker receipt does not match the claimed story intent');
  await confirm(claim.id,token,receipt);
  return {status:'confirmed',workPackageId:receipt.id};
}

module.exports={storyCreatePayload,executeStoryCreate};

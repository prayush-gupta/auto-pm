'use strict';

const uxDelivery=require('../ux-delivery/ux.cjs');
const {containsCredential}=require('../guidance-reference.cjs');

function current(feature){
 const run=feature?.content?.documentation;
 if(!run||run.uxDelivery?.ux?.applicability!=='required')return null;
 const blocker=uxDelivery.technicalBlocker(run,'technical/hld');
 if(blocker)throw Error(blocker.reason);
 const ux=uxDelivery.approvedUx(run);
 const source=run.exports?.['ux/package'];
 if(!ux||!source||(run.publishedVersions?.['ux/package']??ux.revision)!==ux.revision)
  throw Error('Publish the approved UX package in Outline before planning dependent implementation.');
 return {kind:'approved_ux',sourceId:source,revision:ux.revision,url:'/doc/'+source,
  ...(run.uxVisualVersions?.[ux.revision]?{approvedDesigns:run.uxVisualVersions[ux.revision]}:{}),
  excerpt:String(ux.body||'').split('\n').filter(line=>!containsCredential(line)).join('\n').slice(0,1200)};
}

module.exports={current};

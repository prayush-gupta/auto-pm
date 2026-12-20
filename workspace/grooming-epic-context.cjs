'use strict';
// Normal execution settings control this optional step for every project.
const enabled=context=>context.executionSettings?.groomingIncludeEpicContext===true;
function sources(context){
 if(enabled(context))return context.sources||[];
 const storyId=Number(context.work_package_id??context.story?.id);
 return (context.sources||[]).filter(source=>source.origin!=='epic'&&!(['tracker_scope','inherited_tracker_scope'].includes(source.kind)&&Number(source.work_package_id)!==storyId));
}
module.exports={enabled,sources};

'use strict';
function requirements(run){
 return Object.entries(run.approved||{}).flatMap(([key,revision])=>{
  if(!key.startsWith('functional/features/'))return [];
  const page=run.artifacts[key]?.[revision-1];
  return (Array.isArray(page?.data)&&page.data.length?page.data:[{id:key,text:page?.body}])
   .map(({id,text,actor,states,background})=>({key,revision,id,text,
    ...(typeof actor==='string'?{actor}:{}),...(Array.isArray(states)?{states}:{}),...(background===true?{background}:{} )}));
 });
}
function matrix(run,outputs){
 const refs=Object.entries(outputs).flatMap(([kind,files])=>files.map(file=>({...file,kind})));
 const criteria=requirements(run);
 const multipleFeatures=new Set(criteria.map(c=>c.key)).size>1;
 return criteria.map(({key,revision,id,actor,background})=>{
  const links=refs.filter(f=>f.spec?.requirements?.includes(id));
  const screens=links.filter(f=>f.kind==='UI');
  const journeys=links.filter(f=>f.kind==='App flows').flatMap(f=>f.spec.paths??[]);
  const gaps=[];
  if(!background&&!screens.length)gaps.push('Link the visible outcome to a UI screen.');
  if(background&&!links.some(f=>['Workflows','Data flows'].includes(f.kind)&&f.spec.paths?.length))
   gaps.push('Link the background process to a directed workflow or data flow.');
  if(actor&&screens.length&&!screens.some(f=>f.spec.inventory?.roles?.includes(actor)))
   gaps.push('Check the actor for '+id+'.');
  if(!links.length)gaps.push('Link this requirement to a design or clarify its scope.');
  for(const screen of screens){
   const spec=screen.spec,inventory=spec.inventory;
   if(multipleFeatures&&criteria.every(c=>spec.requirements.includes(c.id)))
    gaps.push('Split unrelated criteria on '+screen.title+' and map each to the controls that demonstrate it.');
   if(inventory&&!inventory.requirements?.includes(id))gaps.push('Confirm the criterion in the screen inventory for '+screen.title+'.');
   if(inventory){
    const labels=spec.sections.flatMap(s=>s.controls.map(c=>c.label.trim().toLowerCase()));
    for(const label of inventory.controls)if(!labels.includes(label.trim().toLowerCase()))
     gaps.push('Restore '+label+' on '+screen.title+'.');
    for(const destination of inventory.destinations)if(!outputs.UI.some(f=>f.spec?.title===destination))
     gaps.push('Restore the route from '+screen.title+' to '+destination+'.');
    for(const kind of ['Workflows','Data flows'])if(!links.some(f=>f.kind===kind&&f.spec.paths?.length))
     gaps.push('Map '+id+' to '+kind+'.');
   }
  }
  if(screens.length&&!journeys.length)gaps.push('Add the navigation path for this screen.');
  const frames=links.filter(f=>f.kind==='Wireframes');
  for(const screen of screens){
   const match=frames.findIndex(f=>f.spec.device===screen.spec.device&&f.spec.title?.trim()===screen.spec.title?.trim());
   if(match<0)gaps.push('Add the corresponding wireframe for '+[screen.title,screen.spec.device].filter(Boolean).join(' / ')+'.');
   else {
    const frame=frames.splice(match,1)[0];
    if(screen.spec.inventory){
     const layout=s=>JSON.stringify(s.sections?.map(g=>g.controls.map(c=>[c.role,c.label])));
     if(layout(frame.spec)!==layout(screen.spec))gaps.push('Align wireframe controls with '+screen.title+'.');
    }
   }
  }
  if(run.stale?.[key]||run.stale?.['ux/package'])gaps.push('Refresh outdated designs.');
  return {key,revision,id,execution:'Not run',design:gaps.length?'Review':'Mapped',
   trace:screens.map(({spec})=>({screen:spec.title,actors:spec.inventory?.roles,precondition:spec.inventory?.entry,
    controls:spec.sections?.flatMap(s=>s.controls.map(c=>c.label)),states:spec.inventory?.states,outcomes:spec.inventory?.outcomes})),
   journeys:journeys.map(j=>j.name),screens:screens.map(f=>f.title),
   artifacts:links.map(f=>f.bundleHash),gaps};
 });
}
// Only trusted test-run records can contribute to executed coverage.
function results(rows,version,runs=[]){
 return rows.map(row=>{
  const record=runs.findLast(e=>e.id===row.id&&e.key===row.key);
  const execution=!record?'Not run':
   !version||version.stale||version.archived||record.build!==version.build||record.source!==version.revision||
   record.revision!==row.revision?'Stale':
   record.status==='FAIL'?'FAIL':
   record.status==='PASS'&&record.assertion&&/^[a-f0-9]{64}$/.test(record.evidenceDigest)?'PASS':'Incomplete';
  return {...row,execution};
 });
}
function checkPlan(kind,boards,input,target){
 const reject=message=>{throw Object.assign(Error(message),{code:'UX_CONTROL_INVALID'});};
 const known=new Set(input.requirements?.map(r=>r.id));
 const mixed=new Set(input.requirements?.map(r=>r.key)).size>1;
 for(const board of boards){
  if(known.size&&board.requirements?.some(id=>!known.has(id)))reject('Unknown requirement on '+board.title);
  if(mixed&&kind==='UI'&&[...known].every(id=>board.requirements?.includes(id)))
   reject('Separate unrelated tasks instead of assigning every criterion to '+board.title);
 }
 if(target!==undefined){
  if(boards.length!==1)reject('Revise exactly one board.');
  const prior=input.reviseOnly;
  if(prior?.device&&boards[0].device!==prior.device)reject('Keep the selected platform '+prior.device+'.');
  const missing=prior?.requirements?.filter(id=>!boards[0].requirements.includes(id));
  if(missing?.length)reject('Keep the selected board requirements '+missing.join(', '));
  return;
 }
 if(!['UI','Wireframes'].includes(kind))return;
 if(kind==='UI')for(const r of input.requirements||[]){
  if(!r.background&&!boards.some(b=>b.requirements?.includes(r.id)))reject('Missing screen for '+r.id);
 }
 const missing=(input.platforms||[]).filter(device=>!boards.some(b=>b.device===device));
 if(missing.length)reject('Include screens for '+missing.join(', '));
 if(kind==='Wireframes'){
  const available=boards.slice();
  for(const screen of input.existingScreens.filter(Boolean)){
   const index=available.findIndex(b=>b.device===screen.device&&b.title.trim()===screen.title.trim()&&
    (screen.requirements||[]).every(id=>b.requirements.includes(id)));
   if(index<0)reject('Include a matching wireframe with the same title, platform and requirement links for '+screen.title+' ('+screen.device+').');
   available.splice(index,1);
  }
 }
}
function pixels(bytes){
 const bad=()=>{throw Error('The exported design is empty or unreadable. Check the board and retry.');};
 if(bytes.length<33||bytes.readUInt32BE(16)*bytes.readUInt32BE(20)>16000000)bad();
 const {width,height,data}=require('pngjs').PNG.sync.read(bytes);
 if(width<100||height<100)bad();
 let low=255,high=0,visible=0;
 for(let i=0;i<data.length;i+=4){
  if(data[i+3]<128)continue;
  const v=(data[i]*299+data[i+1]*587+data[i+2]*114)/1000;
  low=Math.min(low,v);high=Math.max(high,v);visible++;
 }
 if(visible<width*height*.01||high-low<40)bad();
 return {width,height,brightnessRange:Math.round(high-low)};
}
module.exports={requirements,results,matrix,pixels,checkPlan};

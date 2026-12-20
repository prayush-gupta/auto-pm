'use strict';
const {UUID}=require('./bundle.cjs');
// Separate from reference reads. Only fixed Penpot operations can reach execute_code.
function author({projectId,fileId,pageId,sessionId,listTools,callTool}){
 if(![projectId,fileId,pageId].every(id=>typeof id==='string'&&UUID.test(id))||!/^[-_A-Za-z0-9]{1,128}$/.test(sessionId))throw Error('Check the Penpot target.');
 async function execute(tag,boards,offset=0,total=boards?.length,progress=false){
  if(!/^[a-f0-9]{64}-[0-4]$/.test(tag))throw Error('Invalid design revision.');
  const {tools}=await listTools();
  if(!tools?.some(t=>t.name==='execute_code'&&t.inputSchema?.properties?.sessionId?.type==='string'))throw Error('Connect a session-aware Penpot MCP server.');
  const code=`
   const page=penpot.currentPage;
   if(penpot.currentFile?.id!=="${fileId}"||page?.id!=="${pageId}")return {error:"target"};
   const owner=page.getPluginData("autopm-owner"), children=page.root.children;
   if(owner?owner!=="${projectId}":children.length>0)return {error:"owner"};
   const key="autopm-${tag}";
   const saved=page.getPluginData(key)||(${progress}&&page.getPluginData(key+"-progress"));
   const describe=s=>({id:s.id,name:s.name,width:s.width,height:s.height,
    labels:s.children?.filter(x=>x.type==="text").map(x=>x.characters),
    textBoxes:s.children?.filter(x=>x.type==="text").map(x=>[x.characters,Math.round(x.x-s.x),Math.round(x.y-s.y),Math.round(x.width),Math.round(x.height),x.fills?.[0]?.fillColor])});
   if(saved){
    const shapes=JSON.parse(saved).map(id=>page.getShapeById(id));
    if(shapes.some(s=>!s))return {error:"missing"};
    return {shapes:shapes.map(describe)};
   }
   ${boards?`
   if(!owner)page.setPluginData("autopm-owner","${projectId}");
   const instructions=JSON.parse(${JSON.stringify(JSON.stringify(boards))});
   let left=children.reduce((x,s)=>Math.max(x,s.x+s.width+100),0);
   const shapes=[],created=[];
   const progressKey=key+"-progress";
   const prior=JSON.parse(page.getPluginData(progressKey)||"[]");
   try {
    if(prior.length<${offset})return {error:"missing"};
    for(const [i,spec] of instructions.entries()){
     const index=i+${offset};
     if(prior[index]){
      const existing=page.getShapeById(prior[index]);
      if(!existing||existing.name!==spec.title)return {error:"missing"};
      shapes.push(describe(existing));continue;
     }
     // Lay out directed paths in the Penpot plugin. Each node, label and
     // connector remains independently editable, including alternate paths.
     if(spec.sections){
      // Materialize the agent's ordered controls using only Penpot primitives.
      const muted=spec.wireframe,accent=muted?'#454545':spec.accent;
      const ink=muted?'#252525':'#17263A',quiet=muted?'#525252':'#475B70';
      const edge=muted?'#858585':'#CED8E2';
      const w=spec.width={mobile:414,tablet:768,desktop:1200}[spec.device];
      const pad=w===414?24:48;
      const columns=w>900&&spec.sections.length>1?2:1;
      const span=(w-pad*2-(columns-1)*32)/columns;
      const layers=spec.layers=[];
      const rect=(x,y,width,height,color)=>layers.push({tool:'createRectangle',x,y,width,height,color});
      const text=(label,x,y,width,height,fontSize,color)=>layers.push({tool:'createText',text:label,x,y,width,height,fontSize,color});
      const lines=(label,width,size)=>Math.ceil(label.length/Math.max(1,Math.floor(width/(size*0.65))));
      const light=[1,3,5].map(i=>parseInt(accent.slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4));
      const onAccent=light[0]*0.2126+light[1]*0.7152+light[2]*0.0722>0.179?'#101010':'#FFFFFF';
      if(muted){
       // Schematic hierarchy: numbered regions, content slots and input affordances.
       spec.background='#FFFFFF';
       const frame=(x,y,width,height,fill='#FFFFFF')=>{
        rect(x,y,width,height,'#757575');
        rect(x+2,y+2,width-4,height-4,fill);
       };
       rect(0,0,w,40,'#E4E4E4');
       text('WIREFRAME   /   '+spec.device.toUpperCase(),pad,11,w-pad*2,20,14,ink);
       const titleH=lines(spec.title,w-pad*2,22)*30;
       text(spec.title,pad,58,w-pad*2,titleH,22,ink);
       const offsets=Array(columns).fill(78+titleH);
       for(const [index,group] of spec.sections.entries()){
        const col=index%columns,x=pad+col*(span+32);
        let y=offsets[col];
        const region=String(index+1).padStart(2,'0')+'    '+group.heading;
        const head=lines(region,span-28,16)*23+22;
        rect(x,y,span,head,'#DADADA');
        text(region,x+14,y+11,span-28,head-18,16,ink);
        y+=head+8;
        for(const item of group.controls){
         const button=['action','secondary'].includes(item.role);
         const option=['choice','selected'].includes(item.role);
         const field=['field','number','date','time','email','tel','textarea'].includes(item.role);
         const offset=option?42:14;
         const labelWidth=span-offset-14;
         const h=lines(item.label,labelWidth,15)*21;
         if(button){
          frame(x,y,span,h+26,item.role==='action'?'#DCDCDC':'#FFFFFF');
          text(item.label,x+offset,y+12,labelWidth,h,15,ink);
          y+=h+38;
         }else if(field){
          text(item.label,x+14,y+4,span-28,h,15,ink);
          y+=h+10;
          const height=item.role==='textarea'?74:40;
          frame(x,y,span,height);
          text(item.role==='field'?'Text input':item.role.toUpperCase(),x+14,y+10,span-28,20,13,quiet);
          y+=height+16;
         }else{
          if(option){
           frame(x+10,y+5,18,18);
           if(item.role==='selected')rect(x+15,y+10,8,8,ink);
          }
          text(item.label,x+offset,y+4,labelWidth,h,15,ink);
          y+=h+10;
          if(!option){
           rect(x+14,y,Math.round((span-28)*0.68),9,'#B8B8B8');
           y+=20;
          }
          rect(x,y,span,1,'#DADADA');y+=10;
         }
        }
        offsets[col]=y+20;
       }
       spec.height=Math.max(...offsets)+pad;
      }else{
      spec.background='#F5F8FB';
      rect(0,0,w,6,accent);
      let top=32;
      const titleHeight=lines(spec.title,w-pad*2,28)*36;
      text(spec.title,pad,top,w-pad*2,titleHeight,28,ink);
      top+=titleHeight+8;
      const repeated=spec.sections.some(g=>g.heading.trim().toLowerCase()===spec.subtitle.trim().toLowerCase());
      const subHeight=repeated?0:lines(spec.subtitle,w-pad*2,16)*23;
      if(!repeated)text(spec.subtitle,pad,top,w-pad*2,subHeight,16,ink);
      const offsets=Array(columns).fill(top+subHeight+26);
      for(const [index,group] of spec.sections.entries()){
       const col=index%columns,x=pad+col*(span+32);
       let y=offsets[col];
       const headingHeight=lines(group.heading,span,19)*26;
       text(group.heading,x,y,span,headingHeight,19,ink);
       y+=headingHeight+10;
       for(const item of group.controls){
        const primary=item.role==='action',selected=item.role==='selected';
        const choice=selected||item.role==='choice';
        const left=choice?46:16,space=span-left-16;
        const h1=lines(item.label,space,16)*22,h2=item.value?lines(item.value,space,14)*20+4:0;
        const field=['field','number','date','time','email','tel','textarea'].includes(item.role);
        if(field){
         text(item.label,x,y,span,h1,16,ink);
         y+=h1+6;
         const height=Math.max(item.role==='textarea'?104:48,h2+24);
         rect(x,y,span,height,quiet);
         rect(x+1,y+1,span-2,height-2,'#FFFFFF');
         const hint={number:'0',date:'YYYY-MM-DD',time:'HH:MM',email:'name@example.com',tel:'Phone number'}[item.role];
         if(item.value||hint)text(item.value||hint,x+16,y+12,space,Math.max(22,h2),14,item.value?ink:quiet);
         y+=height+16;
         continue;
        }
        const height=28+h1+h2;
        rect(x,y,span,height,primary||selected?accent:edge);
        if(!primary)rect(x+1,y+1,span-2,height-2,'#FFFFFF');
        if(choice){
         const dot=(offset,size,color)=>layers.push({tool:'createEllipse',x:x+16+offset,y:y+16+offset,width:size,height:size,color});
         dot(0,18,selected?accent:edge);dot(2,14,'#FFFFFF');if(selected)dot(4,10,accent);
        }
        if(item.role==='notice')rect(x,y,4,height,accent);
        text(item.label,x+left,y+14,space,h1,16,primary?onAccent:ink);
        if(item.value)text(item.value,x+left,y+18+h1,space,h2-4,14,primary?onAccent:quiet);
        y+=height+10;
       }
       offsets[col]=y+18;
      }
      spec.height=Math.max(...offsets)+pad;
     }
     }
     if(spec.paths){
      spec.width=Math.max(620,64+spec.paths.length*360);
      spec.height=226+Math.max(...spec.paths.map(p=>p.transitions.length))*156;
      spec.background='#F4F7FA';
      const layers=spec.layers=[];
      const rect=(x,y,width,height,color)=>layers.push({tool:'createRectangle',x,y,width,height,color});
      const text=(label,x,y,width,height,fontSize,color)=>layers.push({tool:'createText',text:label,x,y,width,height,fontSize,color});
      text(spec.title,40,20,spec.width-80,60,23,'#122742');
      for(const [column,path] of spec.paths.entries()){
       const x=40+column*360;
       text(path.name,x,86,336,32,16,'#116756');
       const node=(name,y)=>{
        rect(x,y,328,66,'#183552');
        text(name,x+14,y+11,300,50,16,'#FFFFFF');
       };
       node(path.start,120);
       for(const [i,edge] of path.transitions.entries()){
        const y=186+i*156;
        rect(x+25,y,3,78,'#116756');
        for(const side of [-1,1]){
         layers.push({tool:'createRectangle',x:x+25+side*5,y:y+65,width:3,height:16,color:'#116756',rotation:side*45});
        }
        text(edge.action,x+48,y+21,274,54,15,'#116756');
        node(edge.to,y+90);
       }
      }
     }
     const board=penpot.createBoard();
     created.push(board);
     board.name=spec.title; board.resize(spec.width,spec.height);
     board.x=left;board.y=0;board.fills=[{fillColor:spec.background,fillOpacity:1}];
     for(const op of spec.layers){
      const shape=op.tool==="createText"?penpot.createText(op.text):op.tool==="createEllipse"?penpot.createEllipse():penpot.createRectangle();
      if(!shape)throw Error("shape");
      created.push(shape);
      board.appendChild(shape);
      if(op.tool==="createText"){shape.fontSize=String(op.fontSize);shape.growType="fixed";}
      shape.resize(op.width,op.height);
      shape.x=board.x+op.x;shape.y=board.y+op.y;
      if(op.rotation)shape.rotation=op.rotation;
      shape.fills=[{fillColor:op.color,fillOpacity:1}];
     }
     shapes.push(describe(board));left+=spec.width+100;
     prior.push(board.id);
     page.setPluginData(progressKey,JSON.stringify(prior));
     created.length=0;
    }
    if(prior.length!==${total})return {shapes};
    page.setPluginData(key,JSON.stringify(prior));
    page.setPluginData(progressKey,"");
    return {shapes};
   } catch(e){
    for(const item of created.reverse()){try{item.remove();}catch{}}
    return {error:"create"};
   }`:'return {shapes:[]};'}`;
  const response=await callTool({name:'execute_code',arguments:{sessionId,code}});
  let result;
  try{result=JSON.parse(response.content[0].text).result;}catch{}
  if(result?.error==='owner')throw Error('Choose an empty Penpot page reserved for this feature.');
  if(result?.error==='target')throw Error('Open the configured file and page in the connected Penpot tab.');
  if(result?.error==='missing')throw Error('A Penpot board was deleted. Restore it or select a new empty page.');
  if(response?.isError||!Array.isArray(result?.shapes)||
     new Set(result.shapes.map(s=>s?.id)).size!==result.shapes.length||
     (boards&&!result.shapes.length)||result.shapes.some(s=>!UUID.test(s?.id)||typeof s.name!=='string'||s.name.length>240))
   throw Error('Penpot could not complete this operation. Check the MCP session and page permissions.');
  return result;
 }
 async function createEach(tag,boards,checkpoint,reconnect,expected=[]){
  const prior=(await execute(tag,undefined,0,undefined,true)).shapes;
  if(expected.some((id,i)=>prior[i]?.id!==id))throw Error('Penpot did not retain the saved boards.');
  if(prior.length>boards.length)throw Error('Unexpected Penpot board count.');
  for(const [index,shape] of prior.entries()){
   if(shape.name!==boards[index].title)throw Error('Saved Penpot board does not match the design plan.');
   await checkpoint(index,shape.id);
  }
  const saved=prior.map(s=>s.id);
  for(let index=prior.length;index<boards.length;index++){
   // Bound managed editor writes and read back the persisted prefix on reconnect.
   if(reconnect&&index-prior.length===3){
    const next=await reconnect();
    return next.createEach(tag,boards,checkpoint,reconnect,saved);
   }
   const board=boards[index];
   require('../project-control.cjs').check();
   const result=await execute(tag,[board],index,boards.length);
   const shape=result.shapes.length===1?result.shapes[0]:result.shapes[index];
   if(!shape||shape.name!==board.title)throw Error('Penpot returned the wrong board.');
   saved.push(shape.id);
   await checkpoint(index,shape.id);
  }
  return execute(tag);
 }
 return {inspect:tag=>execute(tag),create:(tag,boards)=>execute(tag,boards),createEach};
}
module.exports={author};

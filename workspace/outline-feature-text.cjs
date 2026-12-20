'use strict';
const {matchesRendition}=require('./planning-outline.cjs');

// Compare only newly created feature pages. Preserve blocks, list depth,
// table columns, attachment targets, hard breaks and fenced code verbatim.
function blocks(text){
 const out=[],indents=[];
 let fence,paragraph=false;
 for(let line of text.replace(/\r\n?/g,'\n').split('\n')){
  if(fence){
   out.push(line);
   if(line.trim().startsWith(fence))fence=null;
   continue;
  }
  const start=line.match(/^\s*(`{3,}|~{3,})/);
  if(start){fence=start[1];out.push(line);paragraph=false;continue;}
  if(!line.trim()){paragraph=false;continue;}
  line=line.replace(/^ (!\[[^\]]*\]\(\/api\/attachments\.redirect\?id=[a-f0-9-]+\))$/,'$1')
   .replace(/\\\\$/,'\\').replace(/(\\n *)\\\*/g,'$1*')
   .replace(/\*\*\x60\*\*([^\x60]+?)\*\*\x60\*\*/g,'\x60$1\x60')
   .replace(/\x60\*\*([^\x60]+?)\*\*\x60/g,'**\x60$1\x60**');
  if(/^\|.*\|$/.test(line)){
   line=line.replace(/ *\| */g,'|');
   if(/^\|(:?-+:?\|)+$/.test(line))line=line.replace(/-+/g,'---');
  }
  line=line.replace(/(\S) $/,'$1');
  const bullet=line.match(/^( *)([-*+]|\d+[.)]) +/);
  if(bullet){
   const depth=bullet[1].length;
   while(indents.length&&indents.at(-1)>depth)indents.pop();
   if(indents.at(-1)!==depth)indents.push(depth);
   const marker=bullet[2].length===1?'*':bullet[2];
   line=' '.repeat(indents.length-1)+marker+' '+line.slice(bullet[0].length);
  }else if(!paragraph)indents.length=0;
  if(paragraph&&indents.length&&!bullet)line=line.trimStart();
  const block=bullet||/^(?:\s*(?:#{1,6}\s|[0-9]+[.)]\s|>|\|)|!\[| {4})/.test(line);
  if(paragraph&&!block)out[out.length-1]+=' '+line;
  else out.push(line);
  paragraph=(!block||!!bullet)&&!line.endsWith('\\')&&!line.endsWith('  ');
 }
 return JSON.stringify(out);
}
function confirmed(actual,expected){
 return matchesRendition(actual,expected)||typeof actual==='string'&&blocks(actual)===blocks(expected);
}
module.exports={confirmed,blocks};

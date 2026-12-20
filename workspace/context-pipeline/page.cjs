'use strict';
const {createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const headings=['Summary and scope','Requirements and expected behaviour','Constraints and approved decisions','Interfaces and dependencies','Unresolved questions or conflicts'];
// Headings survive Outline's Markdown rendition; HTML comments alone do not.
function parse(text,heading='Model context'){
 if(typeof text!=='string')throw Error('Source text required');
 const lines=text.replace(/\r\n/g,'\n').split('\n');let fence=null,start=-1,end=lines.length;
 for(let i=0;i<lines.length;i++){
  const f=lines[i].match(/^\s*(`{3,}|~{3,})/);if(f){if(!fence)fence=f[1][0];else if(fence===f[1][0])fence=null;continue;}if(fence)continue;
  if(lines[i].trim()==='## '+heading){if(start!==-1)throw Error('Multiple Model context sections');start=i;}
  else if(start!==-1&&end===lines.length&&/^#{1,2} /.test(lines[i]))end=i;
 }
 if(start===-1)return {source:text.trimEnd(),context:null,start,end};
 return {source:[...lines.slice(0,start),...lines.slice(end)].join('\n').trimEnd(),context:lines.slice(start+1,end).join('\n').trim(),start,end,lines};
}
function replace(text,context,heading='Model context'){const p=parse(text,heading);return p.start<0?text.replace(/\s*$/,'')+'\n\n## '+heading+'\n\n'+context+'\n':[...p.lines.slice(0,p.start),'## '+heading,'',context,'',...p.lines.slice(p.end)].join('\n');}
function sections(source){
 const result=[];let heading='Document',start=0;
 for(const m of source.matchAll(/^#{1,6} .+$/gm)){if(m.index>start)result.push({heading,start,end:m.index,text:source.slice(start,m.index)});heading=m[0].replace(/^#+ /,'');start=m.index;}
 if(start<source.length)result.push({heading,start,end:source.length,text:source.slice(start)});return result;
}
function render(facts){return headings.map((h,i)=>'### '+h+'\n\n'+facts.filter(f=>f.category===i).map(f=>'- '+f.text).join('\n')).join('\n\n').trim();}
function manualFacts(context){let category=0;return context.split('\n').flatMap(line=>{const index=headings.indexOf(line.replace(/^### /,''));if(index>=0){category=index;return [];}if(!line.trim())return [];return [{text:line.replace(/^[-*] /,''),category,mandatory:true,state:category===4?'unresolved':'recorded'}];});}
module.exports={hash,headings,parse,replace,sections,render,manualFacts};

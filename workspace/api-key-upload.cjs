'use strict';
const MAX_BYTES=16384;
const invalid=()=>Error('Use a valid UTF-8 text, .env or JSON key file (maximum 16 KiB).');
function candidates(text,kind){
 if(typeof text!=='string'||Buffer.byteLength(text)>MAX_BYTES||!text.trim()||/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]/u.test(text))throw invalid();
 text=text.replace(/^\uFEFF/,'');
 // Text files may contain JSON too. Recognize only a successfully parsed
 // container; never guess which string field is the credential.
 if(kind==='text'&&/^[{[]/.test(text.trim())){try{const value=JSON.parse(text);if(value&&typeof value==='object')kind='json';}catch{ /* A raw pasted token remains plain text. */ }}
 const found=[];
 const add=(name,value)=>{
  if(typeof value!=='string'||!value.trim())return;
  if(value.length>8192||/[\r\n\x00-\x1f\x7f]/.test(value))throw invalid();
  found.push({name,value});if(found.length>64)throw invalid();
 };
 if(kind==='json'){
  let parsed;try{parsed=JSON.parse(text);}catch{throw invalid();}
  const walk=(value,path,depth)=>{
   if(depth>8)throw invalid();
   if(typeof value==='string')add(path||'value',value);
   else if(value&&typeof value==='object')for(const [key,item] of Object.entries(value))walk(item,path?path+'.'+key:key,depth+1);
  };
  walk(parsed,'',0);
 }else if(kind==='env'){
  for(const line of text.split(/\r?\n/)){
   if(!line.trim()||/^\s*#/.test(line))continue;
   const match=/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
   if(!match)throw invalid();
   let value=match[2];
   if(value.startsWith('"')||value.startsWith("'")){
    if(value.at(-1)!==value[0]||value.length<2)throw invalid();
    value=value.slice(1,-1);
   }else value=value.replace(/\s+#.*$/,'').trim();
   add(match[1],value); // Data only: no interpolation, escapes or shell evaluation.
  }
 }else if(kind==='text'){
  for(const [i,line] of text.split(/\r?\n/).entries())if(line.trim())add('Line '+(i+1),line.trim());
 }else throw invalid();
 if(!found.length)throw invalid();
 return found;
}
function select(upload){
 if(!upload||typeof upload!=='object')throw invalid();
 const values=candidates(upload.text,upload.kind);
 if(values.length===1&&upload.selection===undefined)return values[0].value;
 if(!Number.isInteger(upload.selection)||upload.selection<0||upload.selection>=values.length)
  throw Error('Select which entry to use from the uploaded file.');
 return values[upload.selection].value;
}
module.exports={MAX_BYTES,candidates,select};

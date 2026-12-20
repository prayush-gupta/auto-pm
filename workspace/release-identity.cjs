'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
function view({root=__dirname,file='/opt/autopm/runtime-release.json',sourceMode=process.env.AUTO_PM_SOURCE_MODE}={}){
 if(sourceMode==='development')return {mode:'development-mount',revision:null,sourceMatchesManifest:false};
 try{
  const saved=JSON.parse(fs.readFileSync(file,'utf8'));
  if(saved.formatVersion!==1||!saved.files||!Object.keys(saved.files).length)throw Error('Invalid identity');
  let matches=true;
  for(const [name,expected] of Object.entries(saved.files)){
   const target=path.resolve(root,name),relative=path.relative(path.resolve(root),target);
   if(relative.startsWith('..')||path.isAbsolute(relative)){matches=false;break;}
   try{if(fs.lstatSync(target).isSymbolicLink()||createHash('sha256').update(fs.readFileSync(target)).digest('hex')!==expected)matches=false;}catch{matches=false;}
  }
  return {mode:saved.revision?'packaged':'local-build',revision:saved.revision,sourceSha256:saved.sourceSha256,sourceMatchesManifest:matches,checkedFiles:Object.keys(saved.files).length};
 }catch(error){return {mode:error.code==='ENOENT'?'development':'unverified',revision:null,sourceMatchesManifest:false};}
}
module.exports={view};

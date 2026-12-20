'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {randomUUID} = require('node:crypto');
const {contained,scan,EXCLUDED} = require('./intelligence/connectors.cjs');
const {referenceUrl} = require('./guidance-reference.cjs');

function bindings(featureId) {
 const filename = process.env.AUTO_PM_FOLDER_RAG_BINDINGS_FILE;
 if(!filename)return [];
 return Object.entries(JSON.parse(require('node:fs').readFileSync(filename,'utf8')))
  .filter(([,binding])=>binding.enabled===true&&binding.projectId===featureId&&binding.aclMode==='project'&&
    ['files','git'].includes(binding.kind));
}

function selectionPath(value) {
 if(typeof value!=='string'||value.length>500||value.includes('\\')||
  value.split('/').some(part=>!part||part==='.'||part==='..'||part.startsWith('.')))throw Error('Select a relative subfolder within the configured root.');
 return value;
}

async function folderFiles(featureId, id, selection, formats, check) {
 const binding=bindings(featureId).find(([key,b])=>key===id&&b.kind==='files')?.[1];
 if(!binding)throw Error('Select an authorized local folder binding.');
 const relative=selection?selectionPath(selection):'';
 if(EXCLUDED.test(relative)||(binding.excludePrefixes||[]).some(prefix=>relative===prefix||relative.startsWith(prefix.replace(/\/$/,'')+'/')))
  throw Error('The selected subfolder is excluded by its binding.');
 const root=relative ? await contained(binding.root,relative) : await fs.realpath(binding.root);
 const excludePrefixes=relative?(binding.excludePrefixes||[]).filter(prefix=>prefix.startsWith(relative+'/')).map(prefix=>prefix.slice(relative.length+1)):binding.excludePrefixes;
 const {records}=await scan({kind:'files',binding:id,external_id:String(binding.externalId||id)},{[id]:{...binding,root,excludePrefixes}},
  {check,originals:true});
 const selected=records.filter(record=>formats.test(record.id));
 if(!selected.length)throw Error('No supported documents were found in the selected folder.');
 if(selected.length>100)throw Error('Choose a smaller folder with up to 100 supported documents.');
 let total=0;
 const files=[];
 for(const record of selected){
  const file=await contained(root,record.id);
  const handle=await fs.open(file,'r');
  try{
   const {size}=await handle.stat();
   if((total+=size)>20_000_000||size>5_000_000)throw Error('Choose a folder with up to 20 MB of documents and up to 5 MB per file.');
   const bytes=await handle.readFile();
   if(bytes.length!==size)throw Error('File changed during intake. Retry the folder selection.');
   files.push({relative:record.id,name:path.basename(file),bytes});
  }finally{await handle.close();}
 }
 return files;
}

const git = (root,...args)=>promisify(execFile)('git',['-C',root,...args],{
 timeout:30000,maxBuffer:1024*1024,env:{PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0'}
}).then(({stdout})=>stdout.trim()).catch(()=>{throw Error('The authorized local Git snapshot is unavailable. Check the repository mapping.');});

async function repositorySnapshot({featureId,repositoryId,branch,bindingId,base,subfolder='',head}) {
 const binding=bindings(featureId).find(([id,b])=>id===bindingId&&b.kind==='git'&&String(b.externalId)===repositoryId)?.[1];
 if(!binding)throw Error('Select a local Git binding for the Project repository.');
 const root=await fs.realpath(binding.root);
 const commit=await git(root,'rev-parse','--verify','refs/heads/'+branch+'^{commit}');
 if(commit!==head)throw Error('Local Git and Runner disagree on the selected branch head.');
 const remote=referenceUrl(await git(root,'remote','get-url','origin'));
 if(!remote)throw Error('Configure a credential-free HTTPS origin on the authorized clone.');
 if(subfolder){
  selectionPath(subfolder);
  if(await git(root,'cat-file','-t',commit+':'+subfolder)!=='tree')throw Error('Select a repository subfolder at the current branch head.');
 }
 const name='git-'+require('node:crypto').createHash('sha256').update(JSON.stringify([repositoryId,branch,commit])).digest('hex');
 const directory=path.join(base,'source-originals');
 await fs.mkdir(directory,{recursive:true});
 const target=path.join(directory,name);
 const stat=await fs.lstat(target).catch(e=>{if(e.code!=='ENOENT')throw e;});
 if(!stat){
  const temp=path.join(directory,randomUUID()+'.git');
  try{
   await git(root,'clone','--no-local','--no-checkout','--single-branch','--no-tags','--branch='+branch,'--',root,temp);
   if(await git(temp,'rev-parse','HEAD')!==commit)throw Error('The branch changed while retaining the snapshot.');
   await git(temp,'remote','set-url','origin',remote);
   try{await fs.rename(temp,target);}catch(e){if(!['EEXIST','ENOTEMPTY'].includes(e.code))throw e;}
  }finally{await fs.rm(temp,{force:true,recursive:true});}
 }else if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('Repository snapshot location is invalid.');
 if(await git(target,'rev-parse','HEAD')!==commit||await git(target,'remote','get-url','origin')!==remote)
  throw Error('Retained snapshot identity does not match the authorized repository.');
 return {repositoryId,branch,commit,remote,subfolder,snapshot:name};
}

module.exports={bindings,folderFiles,repositorySnapshot};

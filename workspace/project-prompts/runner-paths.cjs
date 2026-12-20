'use strict';
const reserved=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const qaKey='runner.qaStageOne';
const stacks={
 'python-v1':{
  suffix:'py',
  test:'Use unittest in test_*.py. Map criteria in tests/qa/coverage.json to named IDs such as test_title.Title.test_normalize.',
 },
 'node-typescript-v1':{
  suffix:'(?:[cm]?js|[cm]?ts)',
  test:'Use node:test in test_*.mts or test_*.mjs. Import implementation from /qa/src/src/. Map criteria in tests/qa/coverage.json to IDs such as test_title.case.normalizes_title. Use unique identifier names and no external packages.',
 },
};
function stack(name='python-v1'){
 if(!Object.hasOwn(stacks,name))throw Error('Unsupported Runner execution profile');
 return stacks[name];
}
function safe(path){
 return typeof path==='string'&&path.length<=200&&path.split('/').length<=8&&path.split('/').every(part=>/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(part)&&!part.endsWith('.')&&!reserved.test(part.split('.')[0])&&!/^(?:agents|skill)\.md$/i.test(part));
}
function markdown(architecture){
 if(!architecture?.required||!architecture.artifactId||!architecture.manifestHash)return [];
 return Object.values(architecture.context?.files||{}).filter(path=>safe(path)&&path.endsWith('.md'));
}
function pattern(key,profile,source=false){
 const base=stack(profile).suffix;
 const suffix=profile==='node-typescript-v1'&&(source||key!==qaKey)?'(?:[cm]?js|[cm]?ts|html|css)':base;
 const root=source?(profile==='node-typescript-v1'?'src/':''):key===qaKey?'tests/qa/':'src/';
 const part='[A-Za-z0-9_][A-Za-z0-9_-]*';
 const filename='[A-Za-z0-9_][A-Za-z0-9_.-]*';
 const code=`${root}(?:${part}/)*${filename}\\.${suffix}`;
 return !source&&key===qaKey?`^(?:${code}|tests/qa/(?:${part}/)*${filename}\\.(?:json|txt|csv))$`:`^${code}$`;
}
function allowed(path,{key,source=false,profile='python-v1',markdown:approved=[]}={}){
 if(!safe(path))return false;
 return new RegExp(pattern(key,profile,source)).test(path)||((source||key!==qaKey)&&approved.includes(path)&&path.endsWith('.md'));
}
function validateFiles(key,files,approved=[],profile){
 if(!files||Array.isArray(files)||typeof files!=='object'||Object.keys(files).length<1||Object.keys(files).length>32||Buffer.byteLength(JSON.stringify(files))>1048576)throw Error('Runner file proposal exceeds budget');
 const seen=new Set();
 for(const [path,text] of Object.entries(files)){
  if(!allowed(path,{key,profile,markdown:approved})||seen.has(path.toLowerCase())||typeof text!=='string')throw Error('Runner output path or content denied');
  if(/-----BEGIN [^\n]*PRIVATE KEY-----|(?:ghp_|sk-)[A-Za-z0-9_-]{20,}/.test(text))throw Error('Possible credential in Runner artifact');
  seen.add(path.toLowerCase());
 }
 return files;
}
module.exports={safe,markdown,stack,pattern,allowed,validateFiles};

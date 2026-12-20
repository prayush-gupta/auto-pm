'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const exec=promisify(execFile),{text,safeUrl,record}=require('./contracts.cjs');
async function analyzePython(content,b){return new Promise((resolve,reject)=>{
 const child=require('node:child_process').spawn(b.python||'python3',[path.join(__dirname,'code.py')],{stdio:['pipe','pipe','pipe']}),timer=require("./../timeout-policy.cjs").timer("workspace.intelligence.connectors.deadline.1",()=>{child.kill();reject(Error('Code parser timeout'));},30000);let output='';
 child.stdout.on('data',data=>{output+=data;if(output.length>1_000_000){child.kill();reject(Error('Code parser output budget exceeded'));}});child.stderr.resume();child.on('error',reject);child.on('close',code=>{clearTimeout(timer);if(code!==0)return reject(Error('Python source parse failed'));try{resolve(JSON.parse(output));}catch(e){reject(e);}});child.stdin.on('error',reject);child.stdin.end(content);
 });}
const EXCLUDED=/(^|\/)(\.git|\.env[^/]*|node_modules|\.venv|venv|\.state|\.aws|\.ssh|\.codex|\.agents|\.cache|dist|build|__pycache__|package-lock\.json)(\/|$)|\.(?:pem|key|pfx|dpapi|exe|dll|zip|tar|gz|db|sqlite|png|jpe?g|mp4)$/i;
function excluded(name,b){return EXCLUDED.test(name)||(b.excludePrefixes||[]).some(prefix=>name===prefix||name.startsWith(prefix.replace(/\/$/,'')+'/'));}
function binding(config,name){if(/^autopm:[0-9a-f-]{36}$/.test(name)){const projectId=name.slice(7);require('./contracts.cjs').uuid(projectId);return {enabled:true,kind:'autopm',projectId,externalId:projectId,aclMode:'project',internal:true,lifecycleSnapshots:true};}const b=config[name];if(!b||b.enabled!==true||!['project','mapped','native'].includes(b.aclMode))throw Error('Verified source binding unavailable');return b;}
function acl(b,id){if(['project','native'].includes(b.aclMode))return [];const users=b.documentAcl?.[id];if(!Array.isArray(users)||!users.length)throw Error('Source document ACL unresolved');return users;}
async function canRead(b,source,id,actorId,metadata={}){
 if(b.aclMode!=='native'){const users=acl(b,id);return !users.length||users.includes(actorId);}
 const tokenEnv=b.nativeUserTokenEnvs?.[actorId];if(!tokenEnv||!await selfIdentity(b,source,actorId))return false;
 try{
  if(source.kind==='openproject'){const doc=await request({...b,tokenEnv},'/api/v3/work_packages/'+encodeURIComponent(id));if(doc._links?.project?.href?.split('/').pop()!==String(source.external_id))return false;if(metadata.nativeAttachmentId){const attachment=await request({...b,tokenEnv},'/api/v3/attachments/'+encodeURIComponent(metadata.nativeAttachmentId));return attachment._links?.container?.href?.split('/').pop()===String(id);}return true;}
  if(source.kind==='outline'){const doc=(await request({...b,tokenEnv},'/api/documents.info',{body:{id}})).data;if(!doc||doc.deletedAt||doc.archivedAt||doc.collectionId!==source.external_id)return false;if(metadata.nativeRevisionId){const revision=(await request({...b,tokenEnv},'/api/revisions.info',{body:{id:metadata.nativeRevisionId}})).data;return revision?.documentId===id&&!revision.deletedAt;}return true;}
  return false;
 }catch{return false;}
}
async function selfIdentity(b,source,actorId){
 const principal=b.nativePrincipalIds?.[actorId],tokenEnv=b.nativeUserTokenEnvs?.[actorId];if(!principal||!tokenEnv)return false;
 try{if(source.kind==='openproject'){const user=await request({...b,tokenEnv},'/api/v3/users/me');return String(user.id)===String(principal)&&user.status==='active';}
  if(source.kind==='outline'){const auth=(await request({...b,tokenEnv},'/api/auth.info',{body:{}})).data;return String(auth?.user?.id)===String(principal);}
 }catch{}return false;
}
async function canDiscover(b,source,actorId){
 if(b.aclMode==='project')return true;
 if(b.aclMode==='mapped')return Object.values(b.documentAcl||{}).some(users=>Array.isArray(users)&&users.includes(actorId));
 const tokenEnv=b.nativeUserTokenEnvs?.[actorId];if(!tokenEnv||!await selfIdentity(b,source,actorId))return false;
 try{if(source.kind==='openproject'){const p=await request({...b,tokenEnv},'/api/v3/projects/'+encodeURIComponent(source.external_id));return String(p.id)===String(source.external_id);}
  if(source.kind==='outline'){const c=(await request({...b,tokenEnv},'/api/collections.info',{body:{id:source.external_id}})).data;return c?.id===source.external_id;}
 }catch{}return false;
}
const scopedToken=Symbol('project connection');
async function request(b,route,{body,signal}={}){
 const base=new URL(b.url),url=new URL(route,base);if(url.origin!==base.origin||base.username||base.password||!['http:','https:'].includes(base.protocol))throw Error('Source URL denied');
 const token=b[scopedToken]??(b.tokenEnv?process.env[b.tokenEnv]:null);if(b.tokenEnv&&!token)throw Error('Source credential unavailable');
 const headers={...(body?{'Content-Type':'application/json'}:{}),...(token?(b.auth==='n8n'?{'X-N8N-API-KEY':token}:{Authorization:b.auth==='basic'?'Basic '+Buffer.from('apikey:'+token).toString('base64'):'Bearer '+token}):{})};
 const response=await fetch(url,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,headers,redirect:'error',signal:AbortSignal.any([require("./../timeout-policy.cjs").signal("workspace.intelligence.connectors.request.1",30000),...(signal?[signal]:[])])});
 if(!response.ok){await response.body?.cancel();throw Error('Source HTTP '+response.status);}
 const reader=response.body.getReader();const buffers=[];let total=0;try{for(;;){const r=await reader.read();if(r.done)break;total+=r.value.length;if(total>8_388_608)throw Error('Source response too large');buffers.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
 return JSON.parse(Buffer.concat(buffers).toString('utf8'));
}
async function openproject(source,b,{check}){
 const owned=b.workPackageIds===undefined?null:new Set(b.workPackageIds.map(String));
 if(owned&&!owned.size)return {records:[],complete:true,cursor:{offset:0}};
 const records=[],seen=new Set(),statuses=new Map();let offset=1,complete=true,total;
 for(let pages=0;pages<1000;pages++){
  await check();const page=await request(b,`/api/v3/projects/${encodeURIComponent(source.external_id)}/work_packages?pageSize=100&offset=${offset}`);
  const items=page._embedded?.elements;if(!Array.isArray(items))throw Error('Invalid tracker page');
  if(page.total!==undefined){if(!Number.isInteger(page.total)||page.total<0||total!==undefined&&total!==page.total)throw Error('Tracker inventory changed during pagination');total=page.total;}
  for(const wp of items){
   if(wp.id===undefined||seen.has(String(wp.id)))throw Error('Tracker pagination contains duplicate or missing identity');seen.add(String(wp.id));
   const project=wp._links?.project?.href?.split('/').pop();if(String(project)!==String(source.external_id))throw Error('Tracker ownership mismatch');
   if(owned&&!owned.has(String(wp.id)))continue;
   const users=acl(b,String(wp.id));let comments=[],closed=wp._embedded?.status?.isClosed;
   const statusUrl=wp._links?.status?.href;if(typeof closed!=='boolean'&&statusUrl){await check();try{if(!statuses.has(statusUrl)){const status=await request(b,statusUrl);if(typeof status.isClosed!=='boolean')throw Error('Tracker status semantics unavailable');statuses.set(statusUrl,status.isClosed);}closed=statuses.get(statusUrl);}catch{complete=false;}}
   if(wp._links?.activities?.href){let next=wp._links.activities.href;for(let count=0;next&&count<100;count++){await check();const activities=await request(b,next);if(!Array.isArray(activities._embedded?.elements))throw Error('Tracker activities unavailable');comments.push(...activities._embedded.elements.map(a=>a.comment?.raw||a.details?.map(d=>d.raw||'').join('\n')||''));next=activities._links?.nextByOffset?.href||null;if(count===99&&next)throw Error('Activity pagination exceeded');}}
   records.push({id:String(wp.id),title:wp.subject,content:[wp.subject,wp.description?.raw,...comments].filter(Boolean).join('\n\n'),url:new URL('/work_packages/'+wp.id,b.publicUrl||b.url).href,updatedAt:wp.updatedAt,contentType:'work_package',lifecycleStage:wp._links?.status?.title||'',allowedUsers:users,metadata:{workPackageClosed:typeof closed==='boolean'?closed:undefined,acceptanceCriteriaPresent:/(?:^|\n)#{1,6}\s*Acceptance criteria|Given[\s\S]*When[\s\S]*Then/i.test(wp.description?.raw||''),status:wp._links?.status?.title,workPackageId:wp.id,references:Object.values(wp._links||{}).flatMap(v=>Array.isArray(v)?v.map(i=>i.href):v?.href?[v.href]:[])}});
   if(wp._links?.attachments?.href&&b.includeAttachments!==false){
    const attachments=await request(b,wp._links.attachments.href);if(!Array.isArray(attachments._embedded?.elements))throw Error('Attachment list unavailable');
    for(const attachment of attachments._embedded.elements){await check();let content=attachment.description?.raw||'',type='attachment',status='indexed';
     try{content=await extractAttachment(b,attachment);}catch{type='attachment_metadata';status='content_unavailable';complete=false;}
     records.push({id:'wp:'+wp.id+':attachment:'+attachment.id,title:attachment.fileName||attachment.name||'Attachment',content:'Work package '+wp.id+' attachment\n'+(attachment.fileName||attachment.name||'')+'\n\n'+(content||'No extractable attachment text'),url:attachment._links?.downloadLocation?.href?new URL(attachment._links.downloadLocation.href,b.publicUrl||b.url).href:new URL('/work_packages/'+wp.id,b.publicUrl||b.url).href,updatedAt:attachment.createdAt||wp.updatedAt,contentType:type,allowedUsers:users,metadata:{aclKey:String(wp.id),nativeAttachmentId:String(attachment.id),status,references:[String(wp.id)]}});
    }
   }
  }
  if(!page._links?.nextByOffset?.href&&items.length<100||total!==undefined&&offset*100>=total){if(total!==undefined&&seen.size!==total)throw Error('Tracker inventory incomplete');return {records,complete,cursor:{offset}};}offset++;
 }
 throw Error('Tracker pagination exceeded');
}
async function extractAttachment(b,attachment){
 const extension=path.extname(attachment.fileName||attachment.name||'').toLowerCase(),route=attachment._links?.downloadLocation?.href;
 if(!route||!['.md','.txt','.csv','.json','.pdf','.docx','.xlsx','.pptx'].includes(extension)||Number(attachment.fileSize||0)>5_000_000)throw Error('Attachment extraction unavailable');
 const base=new URL(b.url),url=new URL(route,base);if(url.origin!==base.origin)throw Error('Unqualified attachment origin');
 const token=b[scopedToken]??(b.tokenEnv?process.env[b.tokenEnv]:null);if(b.tokenEnv&&!token)throw Error('Attachment credential unavailable');
 const response=await fetch(url,{headers:token?{Authorization:b.auth==='basic'?'Basic '+Buffer.from('apikey:'+token).toString('base64'):'Bearer '+token}:{},redirect:'error',signal:require("./../timeout-policy.cjs").signal("workspace.intelligence.connectors.request.2",30000)});if(!response.ok){await response.body?.cancel();throw Error('Attachment unavailable');}
 const reader=response.body.getReader(),buffers=[];let bytes=0;try{for(;;){const r=await reader.read();if(r.done)break;bytes+=r.value.length;if(bytes>5_000_000)throw Error('Attachment budget exceeded');buffers.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
 const content=Buffer.concat(buffers);if(['.md','.txt'].includes(extension))return content.toString('utf8');
 const temp=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'autopm-rag-attachment-'));
 try{const file=path.join(temp,'document'+extension);await fs.writeFile(file,content);return (await exec(b.python||'python3',[path.join(__dirname,'extract.py'),file],{timeout:require("./../timeout-policy.cjs").value("workspace.intelligence.connectors.timeout.1",60000),maxBuffer:3_000_000})).stdout;}
 finally{const temporaryRoot=path.resolve(require('node:os').tmpdir())+path.sep;if(!path.resolve(temp).startsWith(temporaryRoot)||!path.basename(temp).startsWith('autopm-rag-attachment-'))throw Error('Unexpected extraction directory');await fs.rm(temp,{recursive:true,force:true});}
}
async function outline(source,b,{check}){
 const records=[];let offset=0,complete=true;
 for(let pages=0;pages<1000;pages++){
  await check();const page=await request(b,'/api/documents.list',{body:{collectionId:source.external_id,offset,limit:100}});
  if(!Array.isArray(page.data))throw Error('Invalid Outline page');
  for(const doc of page.data){
   if(doc.collectionId!==source.external_id)throw Error('Outline ownership mismatch');if(doc.archivedAt||doc.deletedAt)continue;
   await check();const full=(await request(b,'/api/documents.info',{body:{id:doc.id}})).data;
   if(!full||full.collectionId!==source.external_id)throw Error('Outline document ownership unavailable');
   records.push({id:doc.id,title:full.title,content:full.text||full.title,url:new URL(full.url,b.publicUrl||b.url).href,updatedAt:full.updatedAt,allowedUsers:acl(b,doc.id),contentType:/requirement/i.test(full.title)?'requirement':/decision|ADR/i.test(full.title)?'decision':'document',metadata:{references:[]}});
   if(b.includeRevisions!==false){let revisionOffset=0;
    for(let pageNumber=0;pageNumber<100;pageNumber++){await check();let page;
     try{page=await request(b,'/api/revisions.list',{body:{documentId:doc.id,offset:revisionOffset,limit:100}});}catch{complete=false;break;}
     if(!Array.isArray(page.data))throw Error('Revision list unavailable');
     for(const entry of page.data){if(entry.documentId!==doc.id)throw Error('Revision ownership mismatch');if(entry.deletedAt)continue;await check();const revision=(await request(b,'/api/revisions.info',{body:{id:entry.id}})).data;if(!revision||revision.documentId!==doc.id)throw Error('Revision ownership unavailable');
      const url=new URL(full.url,b.publicUrl||b.url);url.searchParams.set('revisionId',revision.id);
      records.push({id:'revision:'+doc.id+':'+revision.id,title:revision.title||full.title,content:revision.text||revision.title||full.title,updatedAt:revision.createdAt,contentType:'document_revision',url:url.href,allowedUsers:acl(b,doc.id),metadata:{aclKey:doc.id,nativeRevisionId:revision.id,references:[doc.id],origin:'native_revision'}});
     }
     if(page.data.length<100)break;revisionOffset+=100;if(pageNumber===99)throw Error('Revision history exceeds scan budget');
    }
   }
  }
  if(page.data.length<100)return {records,complete,cursor:{offset}};offset+=100;
 }
 throw Error('Outline pagination exceeded');
}
async function autopm(source,b,{db,check}){
 await check();const p=(await db.query('SELECT id,name,state,content,updated_at FROM pm_workspace.features WHERE id=$1',[source.external_id])).rows[0];if(!p)throw Error('Project unavailable');
 const c=p.content||{},renderList=require('./lifecycle.cjs').renderList;
 const records=[{id:'project',title:p.name,content:'# '+p.name+'\n\nLifecycle: '+p.state+'\n\n## Objective\n'+(c.finalized?.outline?.goal||c.draft?.goal||'No objective recorded.')+'\n\n## Decisions\n'+(renderList(c.decisions)||'No decisions recorded in this source.')+'\n\n## Risks\n'+(renderList(c.risks)||'No risks recorded in this source.'),contentType:'project',lifecycleStage:p.state,updatedAt:p.updated_at,url:'/\u0023project/'+p.id,allowedUsers:acl(b,'project')}];
 for(const [key,versions] of Object.entries(c.documentation?.artifacts||{})){
  const approved=Number(c.documentation.approved?.[key]||0);const v=versions?.[approved-1];if(!v?.body)continue;
  records.push({id:'document:'+key,title:key,content:v.body,updatedAt:v.createdAt||p.updated_at,url:'/#project/'+p.id+'/documentation',contentType:'document',lifecycleStage:p.state,allowedUsers:acl(b,'document:'+key),metadata:{origin:'approved'}});
 }
 for(const s of Object.values(c.bootstrap?.approvedSources||{}))records.push({id:'foundation:'+s.id,title:s.title,content:s.text,updatedAt:p.updated_at,contentType:'architecture',lifecycleStage:p.state,allowedUsers:acl(b,'foundation:'+s.id),url:'/#project/'+p.id+'/work-packages'});
 if(b.lifecycleSnapshots===true){
  const milestones=(c.milestones||c.finalized?.outline?.milestones||[]).map(m=>typeof m==='string'?m:String(m.title||m.name||'Milestone')+(m.status?' — '+m.status:'')).join('\n');
  records.push({id:'lifecycle',title:p.name+' lifecycle snapshot',content:'# '+p.name+' lifecycle snapshot\n\nThis snapshot supplements authoritative records.\n\nLifecycle: '+p.state+'\n\nObjective: '+(c.finalized?.outline?.goal||c.draft?.goal||'Not recorded')+'\n\nMilestones:\n'+(milestones||'Not recorded in this source')+'\n\nDecisions:\n'+(renderList(c.decisions)||'Not recorded in this source')+'\n\nRisks:\n'+(renderList(c.risks)||'Not recorded in this source')+'\n\nBlockers:\n'+(renderList(c.blockers)||'Not recorded in this source')+'\n\nDependencies:\n'+(renderList(c.dependencies)||'Not recorded in this source')+'\n\nRecorded next actions:\n'+(renderList(c.nextActions)||'Not recorded; current evidence must be reviewed before recommending actions')+'\n\nExecution stage: '+String(c.foundationExecution?.status||c.foundationExecution?.phase||'Requires current execution evidence')+'\n\nPublished backlog references: '+Object.keys(c.items||{}).length+'\n\nCompleted, ongoing, outstanding work and release readiness require current tracker, code and testing evidence. No completion percentage is inferred.',updatedAt:p.updated_at,contentType:'lifecycle_snapshot',lifecycleStage:p.state,allowedUsers:acl(b,'lifecycle'),url:'/#project/'+p.id+'/project-intelligence',metadata:{snapshotAt:new Date(Math.floor(Date.now()/10800000)*10800000).toISOString(),references:['project'],origin:'authoritative_workspace_fields'}});
 }
 return {records,complete:true,cursor:{updatedAt:p.updated_at}};
}
async function contained(root,relative){const base=await fs.realpath(root),full=await fs.realpath(path.resolve(base,relative));if(full!==base&&!full.startsWith(base+path.sep))throw Error('Path outside registered root');return full;}
async function files(source,b,{check,originals=false}){
 const records=[],root=await fs.realpath(b.root);let visited=0;
 async function walk(dir){for(const entry of await fs.readdir(dir,{withFileTypes:true})){
  const rel=path.relative(root,path.join(dir,entry.name)).split(path.sep).join('/');if(excluded(rel,b)||entry.isSymbolicLink())continue;
  if(entry.isDirectory()){await walk(await contained(root,rel));continue;}if(!entry.isFile())continue;
  if(++visited>10000)throw Error('Source file count exceeds budget');await check();const full=await contained(root,rel),stat=await fs.stat(full);if(stat.size>5_000_000)throw Error('Source file exceeds extraction budget');
  const extension=path.extname(rel).toLowerCase();if(!['.md','.txt','.csv','.tsv','.json','.xml','.tap','.yaml','.yml','.py','.js','.cjs','.ts','.tsx','.sql','.html','.css','.docx','.xlsx','.pptx','.pdf'].includes(extension)){if(['.doc','.xls','.ppt'].includes(extension))throw Error('Legacy document conversion requires a registered local converter');continue;}
  if(originals){records.push({id:rel,title:rel,content:rel,updatedAt:stat.mtime.toISOString(),allowedUsers:acl(b,rel)});continue;}
  let content;if(['.docx','.xlsx','.pptx','.pdf','.json','.csv','.tsv'].includes(extension)){
   content=(await exec(b.python||'python3',[path.join(__dirname,'extract.py'),full],{timeout:require("./../timeout-policy.cjs").value("workspace.intelligence.connectors.timeout.2",60000),maxBuffer:3_000_000})).stdout;
  }else content=await fs.readFile(full,'utf8');if(!content.trim())continue;
  const parsed=extension==='.py'?await analyzePython(content,b):/\.(?:[cm]?js|tsx?)$/.test(extension)?await require('./syntax.cjs').analyze(content,rel):{};
  let contentType=/(^|\/)tests?\//.test(rel)?'test':/\.(py|[cm]?js|tsx?|sql|html|css)$/.test(extension)?'code':'file',testStatus;
  if(source.kind==='testing'&&['.tap','.json','.xml'].includes(extension)){contentType='test_result';testStatus='unknown';if(extension==='.tap'){const failures=/^# fail (\d+)/m.exec(content);if(failures)testStatus=Number(failures[1])?'failed':'passed';}else if(extension==='.json'){try{const report=JSON.parse(content);if(['passed','failed'].includes(report.status))testStatus=report.status;else if(Number.isInteger(report.stats?.failures))testStatus=report.stats.failures?'failed':'passed';}catch{}}else{const suites=[...content.matchAll(/<testsuite\b[^>]*\b(?:failures|errors)="(\d+)"/g)];if(suites.length)testStatus=suites.some(m=>Number(m[1])>0)?'failed':'passed';}}
  records.push({id:rel,title:rel,content,contentType,updatedAt:stat.mtime.toISOString(),allowedUsers:acl(b,rel),url:b.publicUrl?new URL(rel,b.publicUrl.endsWith('/')?b.publicUrl:b.publicUrl+'/').href:'',metadata:{path:rel,...parsed,...(testStatus?{testStatus}:{})}});
 }}await walk(root);return {records,complete:true,cursor:{files:visited}};
}
async function git(source,b,{check,gitPage}){
 const root=await fs.realpath(b.root),run=args=>exec('git',['-C',root,...args],{timeout:require("./../timeout-policy.cjs").value("workspace.intelligence.connectors.timeout.3",30000),maxBuffer:8_388_608});
 const commit=(await run(['rev-parse','HEAD'])).stdout.trim(),branch=(await run(['rev-parse','--abbrev-ref','HEAD'])).stdout.trim();
 const names=(await run(['ls-tree','-r','-z',commit])).stdout.split('\0').filter(Boolean).filter(line=>line.startsWith('100')).map(line=>line.slice(line.indexOf('\t')+1)),records=[];
 if(gitPage&&(!Number.isSafeInteger(gitPage.offset)||gitPage.offset<0||gitPage.offset>names.length||gitPage.offset&&gitPage.commit!==commit||b.historyCommits!==0))throw Error('Git page revision changed');
 const offset=gitPage?.offset||0,end=gitPage?Math.min(names.length,offset+64):names.length;
 for(const name of names.slice(offset,end)){if(excluded(name,b)||! /\.(md|txt|py|[cm]?js|tsx?|sql|json|ya?ml|html|css|sh|ps1)$/.test(name))continue;if(records.length>=10000)throw Error('Repository exceeds file budget');await check();
  const content=(await run(['show',commit+':'+name])).stdout;if(!content.trim())continue;
  const symbols=[...content.matchAll(/^\s*(?:export\s+)?(?:async\s+)?(?:function|class|def)\s+([\w$]+)/gm)].map(m=>m[1]);
  const imports=content.split('\n').filter(line=>/^\s*(?:import |from |.*require\(['"])/.test(line)).slice(0,100);
  const parsed=name.endsWith('.py')?await analyzePython(content,b):/\.(?:[cm]?js|tsx?)$/.test(name)?await require('./syntax.cjs').analyze(content,name):{symbols,imports};
  records.push({id:name,title:name,content,contentType:/(^|\/)tests?\//.test(name)?'test':'code',allowedUsers:acl(b,name),url:b.publicUrl?b.publicUrl.replace(/\/$/,'')+'/blob/'+commit+'/'+name.split('/').map(encodeURIComponent).join('/'):'',metadata:{path:name,repository:source.external_id,branch,commit,...parsed,origin:'committed'}});
 }
 const historyLimit=b.historyCommits??20;if(!Number.isInteger(historyLimit)||historyLimit<0||historyLimit>100)throw Error('Invalid commit history budget');
 if(historyLimit){const log=(await run(['log','-n',String(historyLimit),'--format=%H%x00%aI%x00%s%x00',commit])).stdout.split('\0');for(let n=0;n+2<log.length;n+=3){const sha=log[n].trim(),updatedAt=log[n+1],subject=log[n+2];if(!sha)continue;await check();
  const changed=(await run(['diff-tree','--root','--no-commit-id','--name-only','-r',sha])).stdout.split('\n').filter(name=>name&&!excluded(name,b));
  const users=acl(b,'commit:'+sha);if(b.aclMode==='mapped'&&changed.some(name=>{const allowed=acl(b,name);return users.some(u=>!allowed.includes(u));}))throw Error('Commit summary ACL exceeds changed-file permissions');
  const patch=changed.length?(await run(['show','--format=','--no-ext-diff',sha,'--',...changed.slice(0,100)])).stdout.slice(0,40000):'';
  records.push({id:'commit:'+sha,title:subject||sha,content:'Commit '+sha+'\n'+subject+'\n\nChanged files:\n'+changed.join('\n')+'\n\nBounded diff:\n'+patch,contentType:'commit',updatedAt,allowedUsers:users,url:b.publicUrl?b.publicUrl.replace(/\/$/,'')+'/commit/'+sha:'',metadata:{repository:source.external_id,branch,commit:sha,path:'',references:changed,origin:'git_history'}});
 }}
 return {records,complete:end===names.length,cursor:{commit,branch,...(gitPage?{offset:end}:{})}};
}
async function database(source,b,{db,check}){
 if(b.databaseUrlEnv){await check();const described=await require('./structured.cjs').describe(b),groups=new Map();for(const c of described.columns){const id=c.table_schema+'.'+c.table_name;if(!groups.has(id))groups.set(id,[]);groups.get(id).push(c);}
  return {records:[...groups].map(([id,columns])=>({id,title:id,content:JSON.stringify({columns,relationships:described.relations.filter(r=>r.table_schema+'.'+r.table_name===id)}),contentType:'schema',allowedUsers:acl(b,id),metadata:{path:id}})),complete:true,cursor:{}};
 }
 // Only the current scoped database's allowlisted schema metadata; never business rows or arbitrary SQL.
 const schemas=b.schemas;if(!Array.isArray(schemas)||schemas.some(s=>! /^[a-zA-Z_][\w]*$/.test(s)))throw Error('Schema allowlist required');await check();
 const rows=(await db.query(`SELECT table_schema,table_name,column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema=ANY($1::text[]) ORDER BY table_schema,table_name,ordinal_position`,[schemas])).rows;
 const groups=new Map();for(const r of rows){const id=r.table_schema+'.'+r.table_name;if(!groups.has(id))groups.set(id,[]);groups.get(id).push(r);}
 return {records:[...groups].map(([id,columns])=>({id,title:id,content:JSON.stringify(columns),allowedUsers:acl(b,id),contentType:'schema',metadata:{path:id}})),complete:true,cursor:{}};
}
async function runner(source,b,{check}){
 const workPackages=b.workPackageIds;if(!Array.isArray(workPackages)||!workPackages.length||workPackages.some(id=>! /^\d+$/.test(String(id))))throw Error('Verified Runner work-package mapping required');
 const records=[];
 for(const wp of workPackages){let cursor=0;
  for(let pages=0;pages<1000;pages++){await check();const page=await request(b,'/v1/jobs?limit=100&work_package_id='+encodeURIComponent(wp)+'&cursor='+cursor);
   if(!Array.isArray(page.jobs))throw Error('Runner job list unavailable');
   for(const job of page.jobs){if(String(job.work_package_id)!==String(wp))throw Error('Runner ownership mismatch');
    records.push({id:job.job_id,title:(job.job_type||'Agent')+' '+job.job_id,content:JSON.stringify({jobId:job.job_id,runId:job.run_id,workPackageId:wp,state:job.state,attempt:job.attempt_number,result:job.result}),contentType:'execution',updatedAt:job.updated_at,allowedUsers:acl(b,job.job_id),metadata:{workPackageId:wp,status:job.state}});
    let after=0;for(let n=0;n<1000;n++){await check();const events=await request(b,'/v1/jobs/'+encodeURIComponent(job.job_id)+'/events?limit=100&after_sequence='+after);if(!Array.isArray(events.events))throw Error('Runner events unavailable');
     for(const event of events.events)records.push({id:job.job_id+':event:'+event.sequence,title:'Execution event '+event.sequence,content:JSON.stringify({type:event.type,data:event.data,runId:event.run_id}),contentType:'execution_event',updatedAt:event.created_at||job.updated_at,allowedUsers:acl(b,job.job_id),metadata:{workPackageId:wp,references:[job.job_id],aclKey:job.job_id}});
     if(!events.truncated)break;if(!Number.isSafeInteger(events.next_cursor)||events.next_cursor<=after)throw Error('Runner event cursor did not advance');after=events.next_cursor;if(n===999)throw Error('Runner event page budget exceeded');
    }
   }
   if(!page.truncated)break;if(!Number.isSafeInteger(page.next_cursor)||page.next_cursor<=cursor)throw Error('Runner cursor did not advance');cursor=page.next_cursor;if(pages===999)throw Error('Runner page budget exceeded');
  }
 }
 return {records,complete:true,cursor:{workPackages:workPackages.length}};
}
async function n8n(source,b,{check}){
 if(!Array.isArray(b.workflowIds)||!b.workflowIds.length)throw Error('Verified workflow ownership mapping required');
 const records=[];for(const id of b.workflowIds){await check();const workflow=await request({...b,auth:'n8n'},'/api/v1/workflows/'+encodeURIComponent(id));if(String(workflow.id)!==String(id))throw Error('Workflow ownership mismatch');
  records.push({id:'workflow:'+id,title:workflow.name,content:JSON.stringify({id:workflow.id,name:workflow.name,active:workflow.active,nodes:(workflow.nodes||[]).map(n=>({name:n.name,type:n.type,typeVersion:n.typeVersion})),connections:workflow.connections}),contentType:'workflow',updatedAt:workflow.updatedAt,allowedUsers:acl(b,'workflow:'+id),metadata:{references:[]}});
  let cursor='';for(let page=0;page<1000;page++){await check();const executions=await request({...b,auth:'n8n'},'/api/v1/executions?workflowId='+encodeURIComponent(id)+'&includeData=false&limit=100'+(cursor?'&cursor='+encodeURIComponent(cursor):''));if(!Array.isArray(executions.data))throw Error('Workflow executions unavailable');
   for(const e of executions.data){if(String(e.workflowId)!==String(id))throw Error('Execution ownership mismatch');records.push({id:'execution:'+e.id,title:workflow.name+' execution '+e.id,content:JSON.stringify({id:e.id,workflowId:e.workflowId,status:e.status,finished:e.finished,startedAt:e.startedAt,stoppedAt:e.stoppedAt}),contentType:'workflow_execution',updatedAt:e.stoppedAt||e.startedAt,allowedUsers:acl(b,'workflow:'+id),metadata:{status:e.status,references:['workflow:'+id],aclKey:'workflow:'+id}});}
   if(!executions.nextCursor)break;if(executions.nextCursor===cursor)throw Error('Workflow cursor did not advance');cursor=executions.nextCursor;if(page===999)throw Error('Workflow page budget exceeded');
  }
 }return {records,complete:true,cursor:{workflows:b.workflowIds.length}};
}
async function infrastructure(source,b,{check}){
 if(!b.inventoryFile)return operational(source,b,{check});
 if(!Array.isArray(b.containers)||!b.containers.length)throw Error('Explicit infrastructure ownership required');await check();
 const stat=await fs.stat(b.inventoryFile);if(stat.size>1_000_000)throw Error('Inventory budget exceeded');const snapshot=JSON.parse(await fs.readFile(b.inventoryFile,'utf8'));
 if(!Array.isArray(snapshot.services)||!snapshot.at)throw Error('Infrastructure snapshot unavailable');
 return {records:snapshot.services.filter(s=>b.containers.includes(s.name)).map(s=>({id:s.name,title:s.name,content:JSON.stringify({name:s.name,image:s.image,status:s.status,health:s.health,dependencies:s.dependencies||[]}),updatedAt:snapshot.at,contentType:'infrastructure',allowedUsers:acl(b,s.name),metadata:{status:s.health||s.status}})),complete:snapshot.complete===true,cursor:{at:snapshot.at}};
}
async function liveWorkPackages(source,b,actorId,check){
 const tokenEnv=b.nativeUserTokenEnvs?.[actorId];if(!tokenEnv)throw Error('Current native project identity unavailable');
 const user={...b,tokenEnv},statuses=await request(user,'/api/v3/statuses'),closed=new Map((statuses._embedded?.elements||[]).map(s=>[String(s.id),s.isClosed])),byStatus={},totals={total:0,closed:0};
 for(let offset=1;offset<=1000;offset++){await check();const page=await request(user,'/api/v3/projects/'+encodeURIComponent(source.external_id)+'/work_packages?pageSize=100&offset='+offset),items=page._embedded?.elements;
  if(!Array.isArray(items))throw Error('Live work-package facts unavailable');
  for(const wp of items){if(wp._links?.project?.href?.split('/').pop()!==String(source.external_id))throw Error('Live tracker ownership mismatch');const label=wp._links?.status?.title||'Unknown',status=wp._links?.status?.href?.split('/').pop();byStatus[label]=(byStatus[label]||0)+1;totals.total++;if(closed.get(status)===true)totals.closed++;}
  if(items.length<100||page.total!==undefined&&offset*100>=page.total)return {...totals,byStatus,complete:true};
 }throw Error('Live work-package pagination budget exceeded');
}
async function operational(source,b,{check}){
 await check();if(!b.path||!b.path.startsWith('/')||b.path.includes('..'))throw Error('Allowlisted read endpoint required');
 const data=await request(b,b.path);const items=b.itemsKey?data[b.itemsKey]:data;if(!Array.isArray(items))throw Error('Structured source list unavailable');
 // Ownership is checked on every record, even when source credentials can read multiple projects.
 const records=items.filter(i=>String(i[b.projectField||'projectId'])===source.external_id).map(i=>({id:String(i.id),title:String(i.title||i.name||i.id),content:JSON.stringify(Object.fromEntries((b.fields||['id','name','status','outcome','error']).map(k=>[k,i[k]]))),allowedUsers:acl(b,String(i.id)),contentType:source.kind,updatedAt:i.updatedAt,url:safeUrl(i.url)}));
 // Generic endpoints require an explicit full-scan assertion; paginated/truncated responses never delete data.
 return {records,complete:b.completeList===true,cursor:{}};
}
const CONNECTORS={openproject,outline,autopm,files,git,database,runner,n8n,infrastructure,testing:files,decisions:files};
async function scan(source,config,context){let b=binding(config,source.binding);b={...b,excludePrefixes:[...(b.excludePrefixes||[]),...(source.exclusions||[])]};if(b.aclMode==='native'){const tokenEnv=b.nativeUserTokenEnvs?.[context.actorId];if(!tokenEnv||!await selfIdentity(b,source,context.actorId))throw Error('Current source identity unavailable');b={...b,tokenEnv};}const run=CONNECTORS[source.kind];if(!run)throw Error('Unsupported source');const service=({openproject:'tracking.openproject',outline:'docs.outline'})[source.kind];
 const result=service&&b.aclMode!=='native'&&b.projectId?
  await require('../project-tracker.cjs').withService({featureId:b.projectId,manager:context.manager},service,
   ({endpoint,token})=>run(source,{...b,url:endpoint,tokenEnv:null,[scopedToken]:token,auth:source.kind==='openproject'?'basic':'bearer'},context)):
  await run(source,b,context);return {...result,records:result.records.filter(r=>!excluded(String(r.id),b)).map(record)};}
module.exports={scan,binding,acl,canRead,canDiscover,liveWorkPackages,request,contained,CONNECTORS,EXCLUDED};

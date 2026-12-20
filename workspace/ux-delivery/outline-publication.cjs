'use strict';
const {setTimeout:wait}=require('node:timers/promises');
const {ensureFeaturePage}=require('../outline-collections.cjs');
const pkg=require('./outline-package.cjs');
const control=require('../project-control.cjs');

function archive(prototype){
 // Reproducible, inert attachment. Only this fixed file name goes into the ZIP.
 return require('node:child_process').execFileSync(process.platform==='win32'?'python':'python3',['-c',[
  'import io,sys,zipfile',
  'buf=io.BytesIO()',
  'with zipfile.ZipFile(buf,"w") as z: z.writestr(zipfile.ZipInfo("prototype.html"),sys.stdin.buffer.read(),compress_type=zipfile.ZIP_DEFLATED)',
  'sys.stdout.buffer.write(buf.getvalue())'
 ].join('\n')],{input:pkg.html(prototype),maxBuffer:16777216,windowsHide:true});
}

async function upload(call,documentId,name,bytes,contentType){
 const ticket=await call('attachments.create',{name,documentId,contentType,size:bytes.length});
 const url=ticket.attachment?.url;
 if(ticket.mode!=='post'||ticket.uploadUrl!=='/api/files.create'||!ticket.form||
    !/^\/api\/attachments\.redirect\?id=[0-9a-f-]{36}$/.test(url)||
    url!=='/api/attachments.redirect?id='+ticket.attachment.id)
  throw Error('Expected a local Outline attachment for the UX package.');
 const form=new FormData();
 for(const [k,v] of Object.entries(ticket.form))form.append(k,String(v));
 form.append('file',new Blob([bytes],{type:contentType}),name);
 await call('files.create',form);
 return url;
}
async function publish(db,p,save,call){
 const run=p.content.documentation,revision=run.approved['ux/package'];
 const parentDocumentId=run.exports['ux/package'];
 if(!parentDocumentId||!revision||run.publishedVersions?.['ux/package']!==revision)return;
 const inventory=run.uxVisualVersions?.[revision];
 if(!inventory?.length&&!run.prototypes?.length)return;
 const collectionId=p.content.outlineCollection?.id;
 const parent=await call('documents.info',{id:parentDocumentId});
 const marker=require('../services.cjs').hash(JSON.stringify([p.id,'stage:ux/package']));
 if(!collectionId||parent.id!==parentDocumentId||parent.collectionId!==collectionId||
    !parent.publishedAt||parent.deletedAt||!parent.text?.split(/\r?\n/).includes('Auto-PM Feature publication: '+marker))
  throw Error('The Outline UX destination does not match this feature.');
 const images=await pkg.images(db,p,revision);
 const prototype=pkg.preview(p,revision);
 const identity=pkg.digest(JSON.stringify([p.id,run.id,revision,collectionId,parentDocumentId,inventory,prototype?.build,prototype?.stale]));
 const state=run.uxOutline??={identity,uploads:{},pages:{}};
 if(state.identity!==identity)throw Error('The UX package changed during export. Reconcile the saved publication first.');
 const limited=async(action,body)=>{
  for(let n=0;;n++){
   control.check();
   try{return await call(action,body);}
   catch(error){
    if(error.status!==429||n>=2)throw error;
    await wait(61000,undefined,{signal:control.signal()});
   }
  }
 };
 async function asset(name,bytes,type){
  const hash=pkg.digest(bytes);
  if(state.uploads[hash])return state.uploads[hash];
  const url=await upload(limited,parentDocumentId,name,bytes,type);
  state.uploads[hash]=url;
  await save(db,p,'outline','Uploaded UX attachment',{revision,name,hash});
  return url;
 }
 async function page(index,title,body){
  if(state.pages[index])return;
  const key='ux-assets:'+identity+':'+index;
  const doc=await ensureFeaturePage(db,p,save,{key,title,body,parentDocumentId},limited);
  state.pages[index]=doc.id;
  await save(db,p,'outline','Published UX reference',{revision,title,id:doc.id});
 }
 for(const kind of new Set(images.map(image=>image.kind))){
  const entries=[];
  for(const [i,image] of images.entries()){
   if(image.kind!==kind)continue;
   const url=await asset('design-'+(i+1)+'.png',image.bytes,'image/png');
   const title=String(image.title).replace(/[^\p{L}\p{N} .,:()/-]/gu,' ').replace(/\s+/g,' ').trim();
   entries.push('## '+(title||'Design '+(i+1))+'\n\n![Design '+(i+1)+']('+url+')');
  }
  await page('gallery-'+kind,kind,entries.join('\n\n'));
 }
 if(prototype){
  await page('prototype','Interactive prototype',prototypeText(p.id,prototype));
 }
}

function prototypeText(featureId,prototype,origin=process.env.IAM_PUBLIC_ORIGIN||'https://localhost:8780'){
 const url=new URL(origin);
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash||
    !/^[a-f0-9-]{36}$/.test(featureId)||!/^[a-f0-9]{64}$/.test(prototype.build))
  throw Error('A trusted Auto-PM address and prototype build are required.');
 url.hash='feature/'+featureId+'/prototype/'+prototype.build;
 return [
  '[Launch interactive prototype]('+url.href+')',
  'Opens in Auto-PM. Sign in with an account that can view this feature.',
  'Unverified simulation. Use sample data only.',
  ...(prototype.stale?['This preview predates changes to its inputs. Refer to the approved designs for current requirements.']:[])
 ].join('\n\n');
}
module.exports={archive,upload,publish,prototypeText};

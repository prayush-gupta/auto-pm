// Trusted harness copied into the existing networkless QA sandbox.
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve,extname} from 'node:path';
import {verify} from '/opt/autopm/runner/visual_qa.mjs';
const input=JSON.parse(await readFile('/qa/visual-input.json','utf8'));
const root=resolve('/qa/src',input.staticRoot??'');
if(!root.startsWith('/qa/src'))throw Error('Invalid preview root');
const server=createServer(async(req,res)=>{
 try{
  const relative=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(relative.split('/').some(p=>p.startsWith('.')))throw Error('Hidden paths unavailable');
  const file=resolve(root,'.'+(relative==='/'?'/index.html':relative));
  if(!file.startsWith(root+'/'))throw Error('Preview path unavailable');
  const bytes=await readFile(file);if(bytes.length>4*1024*1024)throw Error('Preview file too large');
  res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.json':'application/json'})[extname(file)]??'application/octet-stream');res.end(bytes);
 }catch{res.writeHead(404).end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
try{
 const result=await verify(input,{previewOrigin:'http://127.0.0.1:'+server.address().port,artifactDir:'/tmp/visual-evidence',timeoutMs:30000});
 for(const shot of result.screenshots)shot.base64=(await readFile('/tmp/visual-evidence/'+shot.path)).toString('base64');
 console.log(JSON.stringify(result));
}finally{await new Promise(r=>server.close(r));}

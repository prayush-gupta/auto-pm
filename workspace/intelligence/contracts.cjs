'use strict';
const crypto=require('node:crypto');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash=v=>crypto.createHash('sha256').update(typeof v==='string'?v:JSON.stringify(v)).digest('hex');
function uuid(v){if(typeof v!=='string'||!UUID.test(v))throw Error('Invalid identifier');return v;}
function text(v,max=4000){if(typeof v!=='string'||!v.trim()||v.length>max)throw Error('Invalid text');return v.trim();}
function safeUrl(v){if(!v)return '';try{const u=new URL(v,'http://autopm.invalid');if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return '';for(const key of [...u.searchParams.keys()])if(/token|key|secret|password|authorization/i.test(key))u.searchParams.delete(key);return v.startsWith('/')?u.pathname+u.search+u.hash:u.href;}catch{return '';}}
const SECRET=/(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\b(?:[\w-]*(?:password|secret|token)|api[_-]?key|authorization)["']?\s*[:=]\s*\S+|\bBearer\s+[\w.+/=-]{8,})/i;
function redact(v){return String(v).replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|$)/g,match=>'[Private key excluded]'+'\n'.repeat(match.split('\n').length-1)).replace(/\b(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,'[Credential excluded]').replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s@]+@/gi,'$1[Credentials excluded]@').split('\n').map(line=>SECRET.test(line)?'[Sensitive line excluded]':line).join('\n');}
function citationUrl(b,raw){const value=safeUrl(raw);if(!value)return '';if(value.startsWith('/'))return b.kind==='autopm'?value:'';if(!b.publicUrl&&!b.url)return '';try{return new URL(value).origin===new URL(b.publicUrl||b.url).origin?value:'';}catch{return '';}}
function record(raw){
 let source=text(raw.content,2_000_000);
 if(/^(?:\{|\[)/.test(source)){let value,parsed=false;try{value=JSON.parse(source);parsed=true;}catch{}if(parsed){const clean=(v,depth=0)=>{if(depth>100)throw Error('Structured source nesting exceeds budget');return Array.isArray(v)?v.map(x=>clean(x,depth+1)):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([k])=>! /password|secret|token|api[ _-]?key|authorization|private[ _-]?key|credential|^(?:salt|hash)$/i.test(k)).map(([k,x])=>[k,clean(x,depth+1)])):v;};source=JSON.stringify(clean(value),null,2);}}
 if(/^\s*["']?(?:password|api[ _-]?key|access[ _-]?token|private[ _-]?key|secret)["']?\s*:\s*$/im.test(source)||/^\s*\|\s*(?:password|api[ _-]?key|access[ _-]?token|private[ _-]?key|secret)\s*\|/im.test(source))throw Error('Unresolved sensitive field structure; exclude or normalize this source');
 const body=redact(source);
 const updated=new Date(raw.updatedAt||Date.now());if(!Number.isFinite(+updated))throw Error('Invalid source timestamp');
 const users=raw.allowedUsers||[];if(!Array.isArray(users)||users.length>1000)throw Error('Invalid source ACL');users.forEach(uuid);
 const metadata=JSON.parse(JSON.stringify(raw.metadata||{}));
 // Metadata is deliberately allowlisted; source connection/credential data never enters the index.
 const allowed=['path','repository','branch','commit','symbols','ranges','imports','startLine','endLine','heading','references','status','requirementId','workPackageId','testStatus','origin','aclKey','snapshotAt','acceptanceCriteriaPresent','workPackageClosed','nativeRevisionId','nativeAttachmentId'];
 const sanitize=(value,depth=0)=>{if(depth>6)return null;if(typeof value==='string')return /^https?:\/\//.test(value)?safeUrl(value):redact(value);if(Array.isArray(value))return value.slice(0,1000).map(v=>sanitize(v,depth+1));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,50).map(([k,v])=>[k,sanitize(v,depth+1)]));return value;};
 const cleaned=Object.fromEntries(Object.entries(metadata).filter(([k])=>allowed.includes(k)).map(([k,v])=>[k,sanitize(v)]));
 cleaned.references=[...new Set([...(Array.isArray(cleaned.references)?cleaned.references:[]),...body.matchAll(/\b(?:REQ|ADR|WP|TEST)-\d+\b|https?:\/\/[^\s)]+\/work_packages\/\d+/g)].map(v=>Array.isArray(v)?v[0]:v))].slice(0,200);
 const base={id:text(String(raw.id),1000),title:redact(text(raw.title||String(raw.id),1000)),content:body,url:safeUrl(raw.url),contentType:raw.contentType||'document',lifecycleStage:String(raw.lifecycleStage||'').slice(0,80),updatedAt:updated.toISOString(),allowedUsers:users,metadata:cleaned};
 const contentHash=hash(body),version=hash({...base,content:contentHash,updatedAt:raw.updatedAt||''});
 return {...base,contentHash,version};
}
function chunks(item,{size=2400,overlap=240}={}){
 if(!Number.isInteger(size)||size<100||!Number.isInteger(overlap)||overlap<0||overlap>=size)throw Error('Invalid chunk configuration');
 const result=[];let heading='',offset=0;
 if(['code','test'].includes(item.contentType)&&item.metadata?.ranges?.length){
  const lines=item.content.split('\n'),covered=new Set();
  const emit=(body,label,line)=>{for(let n=0;n<body.length;n+=size-overlap){result.push({id:hash([item.id,item.version,label,line,n]),content:body.slice(n,n+size),heading:label,startLine:line+body.slice(0,n).split('\n').length-1});if(n+size>=body.length)break;}};
  for(const range of item.metadata.ranges){const body=lines.slice(range.startLine-1,range.endLine).join('\n');emit(body,range.symbol,range.startLine);for(let n=range.startLine-1;n<range.endLine;n++)covered.add(n);}
  for(let n=0;n<lines.length;n++){if(covered.has(n))continue;const start=n;while(n+1<lines.length&&!covered.has(n+1))n++;const body=lines.slice(start,n+1).join('\n');if(body.trim())emit(body,'module',start+1);}return result;
 }
 for(const section of item.content.split(/(?=^#{1,6} )/m)){
  heading=/^#{1,6}\s+(.+)/.exec(section)?.[1]||heading;
  for(let start=0;start<section.length;start+=size-overlap){const content=section.slice(start,start+size);result.push({id:hash([item.id,item.version,offset+start]),content,heading,startLine:item.content.slice(0,offset+start).split('\n').length});if(start+size>=section.length)break;}
  offset+=section.length;
 }
 return result;
}
function cosine(a,b){if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length||!a.length||[...a,...b].some(v=>!Number.isFinite(v)))return 0;const d=Math.hypot(...a)*Math.hypot(...b);return d?a.reduce((s,v,i)=>s+v*b[i],0)/d:0;}
function intent(q){return /\b(count|how many|currently|status|blocked|outstanding|stage|next actions)\b/i.test(q)?'operational':/\b(history|historical|between|changed|previous|decision)\b/i.test(q)?'historical':'knowledge';}
module.exports={UUID,uuid,text,hash,safeUrl,citationUrl,redact,record,chunks,cosine,intent};

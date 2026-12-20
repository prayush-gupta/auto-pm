const {createHash}=require('node:crypto');
const {discoverInitiatives}=require('./planning-model.cjs');

function planLinks(source){
  const origin=new URL(process.env.OUTLINE_PLANNING_URL||'http://127.0.0.1:3000');
  const hosts=new Set([origin.hostname,'localhost','127.0.0.1','host.docker.internal','outline']);
  const base=new URL(source.url,origin);
  return [...new Set((source.text.match(/https?:\/\/[^\s<>()]+|(?<=\()\/doc\/[\w-]+/g)||[]).filter(ref=>{
    try{
      const url=new URL(ref,base);
      return ['http:','https:'].includes(url.protocol)&&hosts.has(url.hostname)&&url.port===origin.port&&
        !url.username&&!url.password&&!url.search&&!url.hash&&/^\/doc\/[\w-]+$/.test(url.pathname);
    }catch{return false;}
  }))].slice(0,40);
}

async function developmentBinding(source,ref,outline){
  if(!ref)return null;
  const origin=process.env.OUTLINE_PLANNING_URL||'http://127.0.0.1:3000';
  const url=new URL(ref,new URL(source.url,origin));
  const slug=url.pathname.split('/').at(-1);
  const id=slug.match(/[A-Za-z0-9]{10}$/)?.[0]||slug;
  let plan;
  try{plan=await outline('documents.info',{id});}
  catch(error){
    if(/HTTP (403|404)/.test(error.message))return null;
    throw error;
  }
  if(!plan?.id||!plan.collectionId||!plan.text||plan.url!==url.pathname&&plan.url!==url.href)return null;
  const collection=await outline('collections.info',{id:plan.collectionId});
  if(collection.id!==plan.collectionId)return null;
  if(collection.name!=='Development Plans'){
    const sourceDocument=await outline('documents.info',{id:source.id});
    if(sourceDocument.id!==source.id||sourceDocument.collectionId!==plan.collectionId)return null;
  }
  const key=plan.text.match(/^Initiative: ([\w-]{1,100})\s*$/m)?.[1];
  const sourceUrl=new URL(source.url,url).href;
  if(!key||new URL(sourceUrl).origin!==url.origin||!plan.text.includes(sourceUrl))return null;
  return {key,sourceUrl,planId:plan.id,planUrl:url.href,collectionId:plan.collectionId};
}

const tidy=value=>String(value||'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
async function discoverForPage(source,prior,outline,discover=discoverInitiatives,onIssue){
  const found=await discover(source,planLinks(source),undefined,onIssue);
  const keys=new Set();
  const initiatives=[];
  for(const item of found){
    const uniqueLink=item.planUrl&&found.filter(row=>row.planUrl===item.planUrl).length===1;
    const binding=uniqueLink?await developmentBinding(source,item.planUrl,outline):null;
    const evidence=tidy(item.evidence);
    let known=prior.filter(row=>tidy(row.proposal.discoveryEvidence||row.proposal.evidence)===evidence||
      tidy(row.proposal.title)===tidy(item.title));
    if(!known.length){
      const overlap=prior.filter(row=>{
        const previous=tidy(row.proposal.discoveryEvidence||row.proposal.evidence);
        return Math.min(previous.length,evidence.length)>=20&&(evidence.includes(previous)||previous.includes(evidence));
      });
      if(overlap.length===1)known=overlap;
    }
    // A plan header is part of its accepted identity. Preserve an already reviewed mapping.
    const locked=known.find(row=>row.epic_id||['linked','rejected'].includes(row.status));
    if(locked)continue;
    const previous=known.length===1?known[0]:null;
    const key=binding?.key||previous?.initiative_key||
      'initiative-'+createHash('sha256').update(evidence).digest('hex').slice(0,24);
    if(keys.has(key))throw Error('Several initiatives resolve to the same development plan or review identity');
    keys.add(key);
    initiatives.push({...binding,key,title:item.title,discoveryEvidence:item.evidence,sourcePlanLink:item.planUrl,
      supersededKey:previous?.initiative_key!==key?previous?.initiative_key:undefined});
  }
  return initiatives;
}

module.exports={discoverForPage};

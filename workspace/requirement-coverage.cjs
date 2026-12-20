const {hash}=require('./planning-modes.cjs');
const wordNumbers={'forty eight':48,'one hundred':100,one:1,two:2,three:3,four:4,five:5,ten:10,twenty:20,thirty:30,sixty:60};
const normalize=text=>String(text).normalize('NFKC').toLowerCase()
  .replace(/\b(?:forty[- ]eight|one hundred|one|two|three|four|five|ten|twenty|thirty|sixty)(?=\s+(?:percent|hours?|days?|minutes?|seconds?|weeks?|months?|years?|aed|usd)\b)/g,s=>wordNumbers[s.replace('-',' ')])
  .replace(/\bpercent(?:age)?\b/g,'%').replace(/(\d)\s+%/g,'$1%').replace(/(\d),(?=\d{3}\b)/g,'$1')
  .replace(/\\leq?|≤|\bat most\b|\bno more than\b/g,'<=').replace(/\\geq?|≥|\bat least\b/g,'>=')
  .replace(/\b(?:exceeds?|greater than|more than)\b/g,'>').replace(/\bless than\b/g,'<')
  .replace(/\b(?:microsoft azure|azure cloud)\b/g,'azure').replace(/\bamazon web services\b/g,'aws')
  .replace(/\bgoogle cloud platform\b/g,'gcp').replace(/\bpostgresql\b/g,'postgres')
  .replace(/\b(hours|days|minutes|seconds|weeks|months|years)\b/g,s=>s.slice(0,-1));
const patterns={
  quantity:/\b\d+(?:\.\d+)*(?:%|\s*(?:aed|usd|sar|eur|gbp|mn|million|billion|hour|day|minute|second|week|month|year|ms|gb|mb|rps|requests per second)\b)?/g,
  currency:/\b(?:aed|usd|sar|eur|gbp)\s*\d+(?:\.\d+)*(?:\s*(?:mn|million|billion))?\b|[$€£]\s*\d+(?:\.\d+)*/g,
  limit:/(?:<=|>=|(?<![<>=])[<>](?![=])|\bmaximum\b|\bminimum\b|\bthreshold\b)/g,
  polarity:/\b(?:not|never|prohibited|forbidden|without|exclude[sd]?|except|unless|only|cannot|mustn't|no)\b/g,
  technology:/\b(?:azure|aws|gcp|postgres|redis|docker|kubernetes|python|react|node\.js|terraform|openproject|outline|n8n|ollama|git|tensorflow|pytorch|xgboost|fastapi|nginx|linux|windows|java|javascript|typescript|sql|rest|graphql|oauth\s?2(?:\.0)?|oidc|saml|sftp|https?|tls(?:\s+\d(?:\.\d)?)?|smpp|tcp|udp|aes(?:-\d+)?|iso[- /]?\d+|pci[- ]dss|gdpr|soc\s*2|uae pass|etisalat|mastercard|visa|swift|kyc|aml|api|webhooks?|websocket|json|csv)\b/g,
  constraint:/\b(?:must|shall|required|mandatory|only if|provided that|when|if|before|after|reject|deny|encrypt\w*|validate|retain|fallback|timeout|sla|slo|residency|watchlist|hard stop)\b/g,
};
function items(text){
  const value=normalize(text);
  return Object.entries(patterns).flatMap(([kind,pattern])=>[...value.matchAll(pattern)].map(match=>({kind,value:match[0].replace(/\s+/g,' '),index:match.index})));
}
const terms=text=>new Set(normalize(text).match(/[a-z][a-z0-9-]{2,}/g)?.filter(word=>!['the','and','for','with','must','shall','that','this','will','from','when','are','its','within'].includes(word))??[]);
function compare(excerpt,canonical,item){
  const found=items(canonical);
  if(!found.some(x=>x.kind===item.kind&&x.value===item.value))return false;
  const source=terms(excerpt),target=terms(canonical);
  if(source.size&&[...source].filter(word=>target.has(word)).length/Math.min(source.size,8)<.5)return false;
  for(const kind of ['polarity','limit']){
    const values=list=>new Set(list.filter(x=>x.kind===kind).map(x=>x.value));
    const a=values(items(excerpt)),b=values(found);
    if(a.size!==b.size||[...a].some(x=>!b.has(x)))return false;
  }
  return true;
}
function auditSources(sources,requirements,sections){
  const bySource=new Map(),byLine=new Map();
  for(const row of requirements)for(const ref of row.evidence??[]){
    if(!bySource.has(ref.sourceId))bySource.set(ref.sourceId,new Map());
    bySource.get(ref.sourceId).set(row.key,row);
    const key=JSON.stringify([ref.sourceId,ref.line]);
    if(!byLine.has(key))byLine.set(key,[]);
    byLine.get(key).push({id:row.key,excerpt:ref.text,items:items(ref.text)});
  }
  return sources.map(source=>{
    const candidates=[...(bySource.get(source.id)?.values()??[])];
    const findings=[];
    for(const section of sections(source))for(const [offset,physical] of [
      ...(section.heading?[[-1,section.heading]]:[]),...section.text.split(/\r?\n/).entries(),
    ]){
      for(const excerpt of physical.split(/\\n(?=\s*(?:[-*+]|#))/)){
        const nonRequirement=offset===-1||/^\s*(?:#{1,6}\s*\d+(?:\.\d+)*\s|page\s+\d+\s*$)/i.test(excerpt);
        const sourceText=excerpt.replace(/^\s*\d+[.)]\s+/,'')
          .replace(/\b(?:AC-F-\d+-\d+|F-\d+|REQ[-_ ]?\d+|AS-\d+)\b/gi,'');
        const line=section.offset+offset+1;
        const evidence=byLine.get(JSON.stringify([source.id,line]))??[];
        for(const item of items(sourceText)){
          const possible=candidates.filter(row=>items(row.text).some(x=>x.kind===item.kind&&x.value===item.value));
          const matched=possible.filter(row=>compare(sourceText,row.text,item));
          const supported=evidence.filter(ref=>ref.items.some(x=>x.kind===item.kind&&x.value===item.value)&&
            compare(sourceText,ref.excerpt,item));
          const result=nonRequirement?'NON_REQUIREMENT':matched.length===1||supported.length?'MATCHED':matched.length>1||possible.length?'AMBIGUOUS':'MISSING';
          findings.push({sourceId:source.id,section:section.title,sectionId:section.id,line,excerpt,...item,result,
            matches:supported.length?supported.map(({id,excerpt})=>({id,excerpt})):(matched.length?matched:possible).map(row=>({id:row.key,excerpt:row.text})),
            reason:nonRequirement?'Section heading or explicit page/numbering marker':result==='AMBIGUOUS'?'Multiple candidates or incompatible polarity, limit, or surrounding context':result==='MISSING'?'No same-page canonical statement contains this item':null});
        }
      }
    }
    return {sourceId:source.id,title:source.title??source.categoryKey??source.id,contentHash:hash(source.text),findings};
  });
}
module.exports={auditSources,items,normalize};

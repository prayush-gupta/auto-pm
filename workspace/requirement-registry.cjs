const {hash}=require('./planning-modes.cjs');

const normalize=text=>text.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const order=(left,right)=>left<right?-1:left>right?1:0;

function extractRequirements(sources){
  const requirements=new Map();
  for(const source of [...sources].sort((a,b)=>order(a.id,b.id))){
    let fence=null;
    for(const [index,line] of String(source.text??'').split(/\r?\n/).entries()){
      const marker=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if(fence){
        if(marker&&marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=null;
        continue;
      }
      if(marker){fence=marker[1];continue;}
      const text=line.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/,'').trim();
      if(!text||/^(?:#|>|<!--|\x60)/.test(text)||!/(?:\b(?:must|shall|is required to)\b|^REQ[-_ ]?\d+\b)/i.test(text))continue;
      const normalized=normalize(text.replace(/^REQ[-_ ]?\d+\s*[:.\-]\s*/i,''));
      if(!normalized)continue;
      const key='REQ-'+hash(normalized);
      const requirement=requirements.get(key)??{key,normalized,evidence:[]};
      requirement.evidence.push({sourceId:source.id,line:index+1,text});
      requirements.set(key,requirement);
    }
  }
  return [...requirements.values()].sort((a,b)=>order(a.key,b.key));
}

function syncRequirements(pool,projectId){
  return require('./semantic-requirements.cjs').syncSemanticRequirements(pool,projectId);
}

module.exports={extractRequirements,syncRequirements,normalize};

const {createHash}=require('node:crypto');

const units=new Map([
  ['ms',['s',0.001]],['s',['s',1]],['min',['s',60]],['h',['s',3600]],
  ['B',['B',1]],['KB',['B',1000]],['MB',['B',1000000]],['GB',['B',1000000000]],
  ['KiB',['B',1024]],['MiB',['B',1048576]],['GiB',['B',1073741824]],
]);
const defaultRanks={spec:5,approved_doc:4,doc:3,epic:2,story:1};
function normalize(value,unit){
  const conversion=units.get(unit);
  if(!conversion||typeof value!=='number'||!Number.isFinite(value))return [value,unit??null];
  const converted=value*conversion[1];
  if(!Number.isFinite(converted))throw Error('Fact value exceeds numeric range');
  return [Number(converted.toPrecision(15)),conversion[0]];
}

function compareValues(facts,{ranks=defaultRanks,ignored=new Set()}={}){
  const groups=new Map(),findings=new Map();
  const rank=fact=>ranks[fact.sourceType==='doc'&&fact.approvalStatus==='approved'?'approved_doc':fact.sourceType];
  for(const fact of facts){
    if(fact.kind!=='value')continue;
    const group=groups.get(fact.canonicalKey)||[];
    group.push({...fact,normalized:normalize(fact.value,fact.unit)});
    groups.set(fact.canonicalKey,group);
  }
  for(const [canonicalKey,group] of groups){
    for(const [index,a] of group.entries())for(const b of group.slice(index+1)){
      const sourceA=[a.sourceType,a.sourceId,a.sourceHash],sourceB=[b.sourceType,b.sourceId,b.sourceHash];
      if(a.sourceType===b.sourceType&&a.sourceId===b.sourceId)continue;
      if(a.normalized[1]!==b.normalized[1])continue;
      const equal=JSON.stringify(a.normalized[0])===JSON.stringify(b.normalized[0]);
      const parameters=a.parameters===true||b.parameters===true;
      if(equal&&!parameters)continue;
      const rankA=rank(a),rankB=rank(b);
      if(!Number.isFinite(rankA)||!Number.isFinite(rankB))throw Error('Missing source authority');
      const authority=parameters||rankA!==rankB;
      const type=equal?'parameter_duplication':authority?'drift_from_authority':'value_conflict';
      const sources=[sourceA,sourceB].map(source=>JSON.stringify(source)).sort();
      const gapHash=createHash('sha256').update(JSON.stringify([canonicalKey,...sources])).digest('hex');
      const key=type+':'+gapHash;
      if(ignored.has(gapHash)||findings.has(key))continue;
      const older=Date.parse(a.sourceUpdatedAt)<Date.parse(b.sourceUpdatedAt)?a:b;
      const newer=older===a?b:a;
      const intentional=!equal&&newer.approvalStatus==='approved'&&
        Date.parse(newer.sourceUpdatedAt)>Date.parse(older.sourceUpdatedAt);
      findings.set(key,{gapHash,type,severity:equal?'info':intentional?'low':'medium',confidence:1,
        temporalLabel:intentional?'possible intentional change':null,
        reason:equal?'The Parameters value is repeated.':authority?'The normalized values differ between sources with different authority.':'The normalized values differ between equally ranked sources.',
        authority:{a:rankA,b:rankB,parameters:a.parameters?'a':b.parameters?'b':null},a,b});
    }
  }
  return [...findings.values()];
}
module.exports={normalize,compareValues};

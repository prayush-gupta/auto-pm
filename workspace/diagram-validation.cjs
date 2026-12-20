const {pathToFileURL}=require('node:url');
const loadRenderer=()=>import(pathToFileURL(require.resolve('pele/lazy')).href);
const types=['flowchart','sequenceDiagram','stateDiagram-v2','erDiagram'];
const validatorVersion='pele-1.13.0-grounding-2';
const normalize=value=>String(value??'').normalize('NFC').replace(/\r\n?/g,'\n');
const label=value=>normalize(value).trim();
const terms=value=>label(value).toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const contains=(span,value)=>{
  const needle=terms(value);
  return needle.length>0&&(' '+terms(span).join(' ')+' ').includes(' '+needle.join(' ')+' ');
};

async function renderDiagram(code){
  if(typeof code!=='string'||code.length>12000)throw Error('Invalid diagram source.');
  const pele=await loadRenderer();
  const {svg,links}=await pele.renderAsync('%% auto-diagram id=00000000-0000-4000-8000-000000000000\n'+code,{});
  if(!svg.startsWith('<svg')||links?.length)throw Error('Outline-compatible SVG was not produced.');
  return svg;
}

function graph(ast){
  let nodes,edges;
  if(ast.type==='flowchart'){
    nodes=[...ast.nodes].map(([id,n])=>[id,n.text||id]);
    edges=ast.edges.map(e=>[e.start,e.end,e.text]);
  }else if(ast.type==='sequence'){
    nodes=[...ast.actors].map(([id,n])=>[id,n.description||id]);
    edges=ast.messages.map(e=>[e.from,e.to,e.message]);
  }else if(ast.type==='state'){
    nodes=ast.graph.nodes.map(n=>[n.id,n.shape==='stateStart'?'Start':n.shape==='stateEnd'?'End':n.label]);
    edges=ast.graph.edges.map(e=>[e.start,e.end,e.label]);
  }else if(ast.type==='er'){
    nodes=[...ast.entities].map(([id,n])=>[id,n.alias||n.label]);
    const keys=new Map([...ast.entities].map(([id,n])=>[n.id,id]));
    edges=ast.relationships.map(e=>[keys.get(e.entityA),keys.get(e.entityB),e.roleA,[e.relSpec.cardA,e.relSpec.cardB]]);
  }else throw Error('Unsupported diagram syntax.');
  return {nodes:nodes.map(([id,text])=>[id,label(text)]),edges:edges.map(([from,to,text,cards])=>[from,to,label(text),cards])};
}

const statements={
  flowchart:/^(?:[\w-]+(?:\[[^\[\]\n]+\])?)(?:\s*-->\s*(?:\|[^|]+\|\s*)?[\w-]+(?:\[[^\[\]\n]+\])?)*$/u,
  sequenceDiagram:/^(?:(?:participant|actor)\s+\w+(?:\s+as\s+[\p{L}\p{N} _-]+)?|\w+\s*(?:->>|-->>|->|-->)\s*\w+\s*:\s*[^\n]+)$/u,
  'stateDiagram-v2':/^(?:state\s+"[^"]+"\s+as\s+\w+|(?:\w+|\[\*\])\s*-->\s*(?:\w+|\[\*\])(?:\s*:\s*[^\n]+)?)$/u,
  erDiagram:/^\w+\s*[|o{}]{2}(?:--|\.\.)[|o{}]{2}\s*\w+\s*:\s*(?:"[^"]+"|[\p{L}\p{N}_ -]+)$/u,
};

async function validate(candidate,source,{groundEdit=false,priorGrounding,manual=false}={}){
  const {type,mermaid}=candidate??{};
  let {nodes,edges}=candidate??{};
  if((!types.includes(type)&&!(manual&&type==='gantt'))||typeof mermaid!=='string'||mermaid.length>12000)
    return {kind:'syntax',reason:'Use a supported Mermaid type and a nonempty bounded block.'};
  const raw=normalize(mermaid).trim();
  const fenced=/^```(?:mermaid)?[ \t]*\n([\s\S]*?)\n[ \t]*```$/i.exec(raw);
  const [firstLine,...lines]=(fenced?.[1]??raw).trim().split('\n');
  const header=firstLine.trim();
  const flowchart=/^(?:flowchart|graph)(?:[ \t]+(TD|TB|BT|RL|LR))?$/.exec(header);
  const expected=type==='flowchart'?'flowchart TD':type;
  if(type==='flowchart'?!flowchart:header!==type)
    return {kind:'syntax',reason:'Set the first line of mermaid to "'+expected+'" to match type "'+type+'".'};
  const code=[flowchart?'flowchart '+(flowchart[1]??'TD'):header,...lines].join('\n');
  // Check directives before parsing or rendering any model-produced text.
  if(/%%|<\/?[a-z!]|\b(?:click|href|link|links|javascript|script|classDef|linkStyle|style|class|init)\b|(?:[a-z]{2,}:\/\/|www\.|\]\(|&(?:#|lt;|gt;))|^---/im.test(code))
    return {kind:'security',reason:'Directives, links, resources, HTML and scripts are forbidden.'};
  const allowed=type==='gantt'?
    /^(?:title [^;{}<>]+|dateFormat YYYY-MM-DD|axisFormat (?:%Y-%m-%d|Week %W)|section [^;{}<>]+|[^:;,{}<>]+\s*:\s*(?:milestone,\s*)?\w+,\s*\d{4}-\d{2}-\d{2},\s*\d{1,4}d)$/:
    statements[type];
  if(!lines.some(x=>x.trim())||lines.some(x=>x.trim()&&!allowed.test(x.trim())))
    return {kind:'syntax',reason:'Use only plain nodes, participants, states or entities and explicit edges; avoid unsupported Mermaid statements.'};
  if(manual){
    try{await renderDiagram(code);return {code};}
    catch(error){return {kind:'render',reason:String(error.message).slice(0,500)};}
  }
  let parsed;
  try{
    const pele=await loadRenderer();
    const renderer={flowchart:'flowchart',sequenceDiagram:'sequence', 'stateDiagram-v2':'state',erDiagram:'er'}[type];
    await pele.load(renderer);
    parsed=graph(pele.parse(code));
  }catch(error){return {kind:'syntax',reason:String(error.message).slice(0,500)};}
  const original=normalize(source),nodeTerms=new Map();
  const grounded=(item)=>typeof item?.evidence==='string'&&item.evidence.trim()&&original.includes(normalize(item.evidence));
  const cardinalities={ONLY_ONE:['exactly one','one and only one'],ZERO_OR_ONE:['zero or one','at most one'],
    ZERO_OR_MORE:['zero or more','any number'],ONE_OR_MORE:['one or more','at least one']};
  const matchesCards=(span,cards)=>!cards||cards.every(card=>cardinalities[card]?.some(value=>contains(span,value)));
  if(groundEdit){
    const lines=original.split('\n');
    const previous=[...(priorGrounding?.nodes??[]),...(priorGrounding?.edges??[])]
      .filter(grounded).map(item=>item.evidence);
    const excerpts=[...lines,...lines.slice(0,-1).map((line,index)=>line+'\n'+lines[index+1]),...previous];
    const labels=new Map(parsed.nodes);
    nodes=parsed.nodes.map(([id,label])=>({id,label,evidence:excerpts.find(span=>contains(span,label))}));
    edges=parsed.edges.map(([from,to,label,cards])=>({from,to,label,evidence:excerpts.find(span=>
      contains(span,labels.get(from))&&contains(span,labels.get(to))&&(!label||contains(span,label))&&matchesCards(span,cards))}));
  }
  if(parsed.nodes.length<1||parsed.nodes.length>15||!Array.isArray(nodes)||nodes.length!==parsed.nodes.length||
    !Array.isArray(edges)||edges.length!==parsed.edges.length)
    return {kind:'grounding',reason:'Evidence must cover exactly every parsed node and edge, with 1–15 nodes.'};
  for(const [id,text] of parsed.nodes){
    const matches=nodes.filter(n=>n?.id===id);
    if(matches.length!==1||label(matches[0].label)!==text||!grounded(matches[0])||!contains(matches[0].evidence,text))
      return {kind:'grounding',reason:'Node '+id+' lacks exact evidence for its rendered label.'};
    nodeTerms.set(id,text);
  }
  const remaining=[...edges];
  for(const [from,to,text,cards] of parsed.edges){
    const match=remaining.findIndex(e=>e?.from===from&&e.to===to&&label(e.label)===text&&grounded(e)&&
      contains(e.evidence,nodeTerms.get(from))&&contains(e.evidence,nodeTerms.get(to))&&(!text||contains(e.evidence,text))&&
      matchesCards(e.evidence,cards));
    if(match<0)return {kind:'grounding',reason:'Edge '+from+' to '+to+' lacks evidence for both endpoints and its label.'};
    remaining.splice(match,1);
  }
  try{
    await renderDiagram(code);
  }catch(error){return {kind:'render',reason:String(error.message).slice(0,500)};}
  return {code,...(groundEdit?{grounding:{nodes,edges}}:{})};
}

module.exports={normalize,terms,types,validate,validatorVersion,renderDiagram};

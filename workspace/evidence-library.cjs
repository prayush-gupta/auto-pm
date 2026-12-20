function eligibility(row,now=Date.now()){
  if(!row)return 'EVIDENCE_MISSING';
  if(row.retired||row.superseded_by)return 'EVIDENCE_RETIRED';
  const date=Date.parse(row.retrieved_at??row.received_at);
  if(!Number.isFinite(date)||date>now)return 'EVIDENCE_DATE_UNKNOWN';
  return null;
}

function citations(text){
  return [...new Set((text??'').match(/\bEV-\d+\b/g)??[])];
}

async function retrieve(db,project,{key,topic,inputs=[],purpose}){
  const direct=new Set(inputs.flatMap(input=>citations(input.body??input.summary)));
  const rows=(project.content.researchJournal?.evidence??[]).filter(row=>!eligibility(row));
  if(!rows.length)return [];
  const terms=[...new Set(topic.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)??[])].slice(0,16);
  if(!terms.length)return [];
  const {rows:ranked}=await db.query(`
    SELECT entry->>'evidence_id' AS id,
      ts_rank_cd(to_tsvector('simple',concat_ws(' ',entry->>'title',entry->>'excerpt',entry->>'snippet')),
        websearch_to_tsquery('simple',$2),32) AS rank
    FROM jsonb_array_elements($1::jsonb) AS entry`,[JSON.stringify(rows),terms.join(' OR ')]);
  const ranks=new Map(ranked.map(row=>[row.id,Number(row.rank)]));
  const settings=project.content.settings?.evidenceRanking??{};
  const weight=(key,fallback)=>Number.isFinite(settings[key])&&settings[key]>=0?settings[key]:fallback;
  return rows.map(row=>{
    const rank=ranks.get(row.evidence_id)??0;
    const linked=direct.has(row.evidence_id);
    return {row,rank,score:weight('relevance',5)*rank+weight('direct',2)*Number(linked)+weight('origin',1)*Number(row.artifact_key===key)};
  }).filter(({row,rank})=>(!purpose||row.purpose===purpose||row.investigation||(row.manual&&row.artifact_key===key))&&
    (rank>=weight('minimumRank',0.03)||(row.investigation&&direct.has(row.evidence_id))||(row.manual&&row.artifact_key===key)))
    .sort((a,b)=>b.score-a.score).map(({row})=>row);
}

// Keep citation identity, substantive text and time-sensitive qualifiers in prompts.
function modelEvidence(rows,limits){
  return budgetEvidence(rows,{...limits,forModel:true});
}

function budgetEvidence(rows,{maxBytes=24000,maxExcerpts=20,forModel=false}={}){
  const findings=[],seen=new Set();
  // A UTF-8 byte ceiling is a conservative bound for byte-based tokenizers.
  let remaining=maxBytes-2;
  for(const row of rows){
    const fingerprint=row.url??row.evidence_id;
    if(remaining<100||findings.length>=maxExcerpts)break;
    if(seen.has(fingerprint)||eligibility(row))continue;
    const finding={evidence_id:row.evidence_id,title:row.title,excerpt:row.excerpt??row.snippet,
      retrieved_at:row.retrieved_at??row.received_at,purpose:row.purpose,manual:row.manual,valid_until:row.valid_until};
    if(!forModel)finding.url=row.url;
    const overhead=Buffer.byteLength(JSON.stringify({...finding,excerpt:''}));
    if(!finding.excerpt||overhead>=remaining)continue;
    const bytes=Buffer.from(finding.excerpt);
    finding.excerpt=bytes.subarray(0,remaining-overhead).toString().replace(/\uFFFD$/,'');
    const size=Buffer.byteLength(JSON.stringify(finding));
    if(size>remaining)continue;
    findings.push(finding);
    seen.add(fingerprint);
    remaining-=size+1;
  }
  return findings;
}

function reviewItem(project,{revision,claim,evidenceId,reason}){
  const key=JSON.stringify([project.id,revision,claim,evidenceId,reason]);
  const items=project.content.evidenceReviews??={};
  const at=new Date().toISOString();
  items[key]??={revision,claim,evidenceId,reason,openedAt:at};
  items[key].lastSeenAt=at;
  return items[key];
}

function prepareSnapshots(project,versions){
  const library=new Map((project.content.researchJournal?.evidence??[]).map(row=>[row.evidence_id,row]));
  return versions.map(({version})=>{
    const snapshot={};
    for(const evidenceId of citations(version.body)){
      const row=library.get(evidenceId);
      snapshot[evidenceId]={evidenceId,url:row?.url??null,excerpt:row?.excerpt??row?.snippet??null,
        retrievedAt:row?.retrieved_at??row?.received_at??null,
        ...(row?.investigation?{investigation:row.investigation,reportRevision:row.reportRevision,
         originalEvidenceId:row.originalEvidenceId,excerptHash:row.excerpt_hash}:{})};
    }
    return {version,snapshot};
  });
}

async function planningEvidence(db,project,{key,topic,text}){
  const evidence=budgetEvidence(await retrieve(db,project,{key,topic,inputs:[{body:text}]}));
  if(project.content.researchJournal?.evidence?.length){
    await db.query('INSERT INTO pm_workspace.events(project,actor,action,detail) VALUES($1,$2,$3,$4)',
      [project.id,'research agent','Checked planning evidence gap',{key,gap:!evidence.length,
        reason:evidence.length?'Relevant project evidence is available':'No eligible project evidence matched',
        evidence:evidence.map(row=>row.evidence_id),webSearch:false}]);
  }
  return evidence;
}

async function pinPlanningEvidence(db,projectId,key,revision,body){
  if(!citations(body).length)return;
  const {rows:[project]}=await db.query('SELECT id,content FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
  const [{snapshot}]=prepareSnapshots(project,[{version:{version:revision,body}}]);
  await db.query(`UPDATE pm_workspace.features SET content=jsonb_set(content,'{planningEvidenceSnapshots}',
    $2::jsonb||coalesce(content->'planningEvidenceSnapshots','{}'::jsonb)),version=version+1 WHERE id=$1
    AND NOT coalesce(content->'planningEvidenceSnapshots','{}'::jsonb) ? $3`,
    [projectId,JSON.stringify({[key+'@'+revision]:snapshot}),key+'@'+revision]);
}

module.exports={modelEvidence,eligibility,citations,retrieve,budgetEvidence,prepareSnapshots,reviewItem,planningEvidence,pinPlanningEvidence};

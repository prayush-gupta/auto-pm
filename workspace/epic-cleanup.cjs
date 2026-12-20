const {hash,projectTransaction}=require('./planning-modes.cjs');
const {inventory}=require('./adoption.cjs');
const {rootEpics,linkId,trackerOutcome}=require('./epic-registry.cjs');
const {normalize}=require('./requirement-registry.cjs');
const {verifyTestProject}=require('./epic-structure-sync.cjs');
const {scopeText}=require('./semantic-requirements.cjs');
const {sourceRevision}=require('./epic-structure.cjs');
const {approvedSources}=require('./reconciliation.cjs');

const path=id=>'/api/v3/work_packages/'+id;
const description=row=>String(row.description?.raw??'');
const isId=value=>Number.isSafeInteger(value)&&value>0;

function duplicateProposals(rows){
  const groups=new Map();
  for(const row of rootEpics(rows).sort((a,b)=>a.id-b.id)){
    const key=normalize(row.subject??'');
    if(!key)continue;
    const group=groups.get(key)??[];
    group.push(row);
    groups.set(key,group);
  }
  return [...groups.values()].flatMap(([first,...rest])=>rest.map(other=>({
    title:first.subject, survivorId:first.id, duplicateId:other.id,
    sameDescription:normalize(description(first).replace(/^auto-pm-key:.*$/gm,''))===
      normalize(description(other).replace(/^auto-pm-key:.*$/gm,'')),
    children:rows.filter(row=>linkId(row,'parent')===other.id).map(row=>row.id).sort((a,b)=>a-b),
  })));
}

async function binding(db,projectId){
  await db.query('SELECT id FROM pm_workspace.features WHERE id=$1 FOR UPDATE',[projectId]);
  const {rows:[mode]}=await db.query('SELECT tracker_project_id,epoch FROM pm_planning.project_modes WHERE project_id=$1',[projectId]);
  if(!isId(Number(mode?.tracker_project_id)))throw Error('Confirm an OpenProject binding first.');
  return {trackerId:Number(mode.tracker_project_id),epoch:String(mode.epoch)};
}

async function cleanupInventory(db,projectId,read,bound){
  const all=await inventory(read,bound.trackerId);
  const rows=await require('./feature-tracker-scope.cjs').filterInventory(db,projectId,all);
  const ids=new Set(rows.map(row=>row.id));
  // Moving or closing a parent can affect children outside this Feature.
  if(all.some(row=>!ids.has(row.id)&&ids.has(linkId(row,'parent'))))
    throw Error('An Epic has children outside this Feature. Resolve their ownership before cleanup.');
  return rows;
}

async function reviewProposals(db,projectId,bound,rows){
  const {rows:completed}=await db.query(`SELECT proposal FROM pm_planning.epic_cleanup
    WHERE project_id=$1 AND completed_at IS NOT NULL`,[projectId]);
  const retired=new Set(completed.filter(({proposal})=>proposal.bound.trackerId===bound.trackerId&&
    linkId(rows.find(row=>row.id===proposal.duplicateId)??{},'status')===proposal.retireStatusId)
    .map(({proposal})=>proposal.duplicateId));
  const exact=duplicateProposals(rows).filter(pair=>!retired.has(pair.duplicateId)&&!retired.has(pair.survivorId));
  const {rows:[state]}=await db.query(`SELECT s.structure,s.source_revision,s.needs_review,s.approved_at,d.structure AS draft,p.content
    FROM pm_workspace.features p LEFT JOIN pm_planning.epic_structure s ON s.project_id=p.id
    LEFT JOIN pm_planning.epic_structure_drafts d ON d.project_id=p.id WHERE p.id=$1`,[projectId]);
  if(!state)return exact;
  const current=new Map(rootEpics(rows).map(row=>['TRACKER-'+bound.trackerId+'-'+row.id,row]));
  function packages(pair){
    const left=current.get(pair.leftKey),right=current.get(pair.rightKey);
    if(!left||!right||retired.has(left.id)||retired.has(right.id)||scopeText(trackerOutcome(left))!==scopeText(pair.left.outcome)||
      scopeText(trackerOutcome(right))!==scopeText(pair.right.outcome))return null;
    return [left,right];
  }
  const {rows:decisions}=await db.query(`SELECT left_key,right_key,scope_hash,decision
    FROM pm_planning.epic_decisions WHERE project_id=$1`,[projectId]);
  const choices=new Map(decisions.map(row=>[hash([row.left_key,row.right_key,row.scope_hash]),row.decision]));
  const choice=pair=>choices.get(hash([pair.leftKey,pair.rightKey,pair.scopeHash]));
  const rejected=new Set((state.draft?.comparisons??[]).filter(pair=>
    choice(pair)==='REJECT'||['DISTINCT','PARTIAL_OVERLAP','NEEDS_REVIEW','COMPLEMENTARY','DEPENDENCY','SHARED_CONTEXT'].includes(pair.relationship))
    .map(packages).filter(Boolean).map(pair=>pair.map(row=>row.id).sort((a,b)=>a-b).join(':')));
  const keep=exact.filter(pair=>!rejected.has([pair.survivorId,pair.duplicateId].sort((a,b)=>a-b).join(':')));
  if(!state.structure||!state.approved_at||state.needs_review||state.source_revision!==sourceRevision(approvedSources(state)))return keep;
  const approved=state.structure.comparisons?.filter(pair=>choice(pair)==='ACCEPT'&&
    ['EQUIVALENT','SUBSET'].includes(pair.relationship))??[];
  for(const pair of approved){
    const rowsBySide=packages(pair);
    if(!rowsBySide)continue;
    const [survivor,duplicate]=pair.survivor===pair.leftKey?rowsBySide:[...rowsBySide].reverse();
    const old=keep.findIndex(row=>[survivor.id,duplicate.id].includes(row.survivorId)&&
      [survivor.id,duplicate.id].includes(row.duplicateId));
    const reviewed={title:survivor.subject,survivorId:survivor.id,duplicateId:duplicate.id,relationship:pair.relationship,
      score:pair.score,reason:pair.reason,decisionIdentity:{leftKey:pair.leftKey,rightKey:pair.rightKey,scopeHash:pair.scopeHash},
      sameDescription:scopeText(trackerOutcome(survivor))===scopeText(trackerOutcome(duplicate)),
      children:rows.filter(row=>linkId(row,'parent')===duplicate.id).map(row=>row.id).sort((a,b)=>a-b)};
    if(old>=0)keep[old]=reviewed;
    else keep.push(reviewed);
  }
  return keep;
}

async function previewCleanup(pool,projectId,read){
  return projectTransaction(pool,async db=>{
    const bound=await binding(db,projectId);
    const rows=await cleanupInventory(db,projectId,read,bound);
    return {trackerProjectId:bound.trackerId,inventoryRevision:hash([bound,rows]),before:rootEpics(rows).length,
      proposals:await reviewProposals(db,projectId,bound,rows)};
  });
}

async function executeCleanup(pool,projectId,{inventoryRevision,survivorId,duplicateId,retireStatusId,approved},actor,read,call){
  if(approved!==true||!actor||![survivorId,duplicateId,retireStatusId].every(isId)||
    typeof inventoryRevision!=='string'||!/^[a-f0-9]{64}$/.test(inventoryRevision))
    throw Error('Specify the reviewed inventory, Epic pair, retirement status, and explicit approval.');
  const revision=hash([inventoryRevision,survivorId,duplicateId,retireStatusId]);
  const lookup=async db=>(await db.query('SELECT * FROM pm_planning.epic_cleanup WHERE project_id=$1 AND revision=$2',
    [projectId,revision])).rows[0];
  await projectTransaction(pool,async db=>{
    const bound=await binding(db,projectId);
    await verifyTestProject(call,bound.trackerId);
    if(await lookup(db))return;
    const rows=await cleanupInventory(db,projectId,read,bound);
    if(hash([bound,rows])!==inventoryRevision)throw Error('OpenProject inventory changed. Review a fresh proposal.');
    const pair=(await reviewProposals(db,projectId,bound,rows)).find(row=>row.survivorId===survivorId&&row.duplicateId===duplicateId);
    if(!pair)throw Error('Choose a pair from the reviewed duplicate proposals.');
    await db.query(`INSERT INTO pm_planning.epic_cleanup(project_id,revision,approved_by,snapshot,proposal)
      VALUES ($1,$2,$3,$4,$5)`,[projectId,revision,actor,JSON.stringify(rows),{...pair,bound,retireStatusId}]);
  });
  return projectTransaction(pool,async db=>{
    const bound=await binding(db,projectId);
    const saved=await lookup(db);
    if(hash(saved.proposal.bound)!==hash(bound)||saved.approved_by!==actor)throw Error('Cleanup approval or project binding changed.');
    if(saved.completed_at)return {revision,state:'completed'};
    await verifyTestProject(call,bound.trackerId);
    const {children,decisionIdentity}=saved.proposal;
    if(decisionIdentity){
      const {leftKey,rightKey,scopeHash}=decisionIdentity;
      const {rows:[approval]}=await db.query(`SELECT d.decision,s.needs_review FROM pm_planning.epic_decisions d
        JOIN pm_planning.epic_structure s USING(project_id)
        WHERE d.project_id=$1 AND d.left_key=$2 AND d.right_key=$3 AND d.scope_hash=$4`,[projectId,leftKey,rightKey,scopeHash]);
      if(approval?.decision!=='ACCEPT'||approval.needs_review)throw Error('The approved Epic merge requires fresh review.');
    }
    const history=require('./epic-merge-history.cjs');
    const managed=await history.mergePreflight(db,projectId,bound.trackerId,survivorId,duplicateId,children);
    const status=await call('GET','/api/v3/statuses/'+retireStatusId);
    if(status.id!==retireStatusId||status.isClosed!==true)throw Error('Select a closed retirement status.');
    const current=await cleanupInventory(db,projectId,read,bound);
    const before=new Map(saved.snapshot.map(row=>[row.id,row]));
    const now=new Map(current.map(row=>[row.id,row]));
    const knownChildren=new Set(children);
    if(current.some(row=>linkId(row,'parent')===duplicateId&&!knownChildren.has(row.id)))
      throw Error('The duplicate Epic has new children. Review a fresh proposal.');
    function classify(id,link,target,cascade=0){
      const from=before.get(id),to=now.get(id);
      if(!from||!to||from.subject!==to.subject||description(from)!==description(to)||
        linkId(from,'type')!==linkId(to,'type')||
        ['parent','status'].some(name=>name!==link&&linkId(from,name)!==linkId(to,name)))
        throw Error('Work package changed during cleanup. Review a fresh proposal.');
      const complete=linkId(to,link)===target;
      const expected=from.lockVersion+(complete&&linkId(from,link)!==target?1:0);
      // OpenProject can increment both Epic revisions when moving a child, even though their scope is unchanged.
      if(to.lockVersion<expected||to.lockVersion>expected+cascade||(!complete&&linkId(from,link)!==linkId(to,link)))
        throw Error('Work package revision changed during cleanup. Review a fresh proposal.');
      return !complete;
    }
    const types=await require('./project-types.cjs').binding(db,projectId,call);
    if(children.some(id=>linkId(before.get(id),'type')!==types.story))throw Error('Cleanup can move direct Story children only.');
    const pending=children.filter(id=>classify(id,'parent',survivorId));
    let moved=children.length-pending.length;
    const survivorStatus=linkId(before.get(survivorId),'status');
    classify(survivorId,'status',survivorStatus,moved);
    classify(duplicateId,'status',retireStatusId,moved);
    async function patch(id,key,target,href){
      const previous=now.get(id);
      await call('PATCH',path(id),{lockVersion:previous.lockVersion,_links:{[key]:{href}}});
      const row=await call('GET',path(id));
      if(row.id!==id||linkId(row,'project')!==bound.trackerId||linkId(row,key)!==target||
        row.lockVersion!==previous.lockVersion+1)
        throw Error('OpenProject did not confirm the approved change.');
      now.set(id,row);
    }
    for(const id of pending){
      await patch(id,'parent',survivorId,path(survivorId));
      moved++;
      const refreshed=await cleanupInventory(db,projectId,read,bound);
      if(refreshed.some(row=>linkId(row,'parent')===duplicateId&&!knownChildren.has(row.id)))
        throw Error('The duplicate Epic acquired new children during cleanup.');
      for(const row of refreshed)now.set(row.id,row);
      classify(survivorId,'status',survivorStatus,moved);
      classify(duplicateId,'status',retireStatusId,moved);
    }
    if(classify(duplicateId,'status',retireStatusId,moved))
      await patch(duplicateId,'status',retireStatusId,'/api/v3/statuses/'+retireStatusId);
    await history.recordMerge(db,projectId,revision,managed);
    await db.query('UPDATE pm_planning.epic_cleanup SET completed_at=now() WHERE project_id=$1 AND revision=$2',[projectId,revision]);
    return {revision,state:'completed',moved:children.length};
  });
}

module.exports={duplicateProposals,previewCleanup,executeCleanup};

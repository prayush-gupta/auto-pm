const {randomUUID}=require('node:crypto');
const {classifyDocument,assessDevelopmentPlan}=require('./planning-model.cjs');
const {planningEvidence,pinPlanningEvidence}=require('./evidence-library.cjs');
const {approvedSources}=require('./reconciliation.cjs');
const {usingProject,gateway}=require('./services.cjs');
const {transaction,lockProjectMode,assertMode,hash}=require('./planning-modes.cjs');
const {linkedDevelopmentPlan,writeEpicDocument,organizeEpicClarifications}=require('./planning-outline.cjs');
const {inventory}=require('./adoption.cjs');
const {enqueue}=require('./planning-outbox.cjs');
const {matchedReview,suggestReviewMatches,withSupportingSource,proposalHash:reviewHash}=require('./epic-review-matching.cjs');

async function transact(pool,fn){
  const db=await pool.connect();
  try{return await transaction(db,()=>fn(db));}finally{db.release();}
}
const publicationStarted=`(e.tracker_wp_id IS NOT NULL OR
  (m.epic_id IS NOT NULL AND (i.id IS NULL OR i.state<>'reserved' OR
    i.send_started_at IS NOT NULL OR i.attempt<>0 OR i.external_id IS NOT NULL)))`;

async function scanGeneration(db,projectId){
  const {rows:[row]}=await db.query(`SELECT max(id) AS id FROM pm_workspace.events
    WHERE project=$1 AND action='Cleared Epic review queue'`,[projectId]);
  return row.id;
}

async function clearEpicReviews(pool,projectId,{epoch,actor,scanReset}){
  if(!actor)throw Error('A signed-in reviewer is required');
  return transact(pool,async db=>{
    // Delivery uses the same project lock before claiming an OpenProject write.
    assertMode(await lockProjectMode(db,projectId),'incremental',epoch);
    if((scanReset??null)!==await scanGeneration(db,projectId))
      throw Error('Epic Review was already reset. Reload the project to continue.');
    const {rows}=await db.query(`SELECT m.epic_id,i.id AS intent_id,${publicationStarted} AS publication_started
      FROM pm_planning.doc_epic_map m LEFT JOIN pm_planning.epics e ON e.id=m.epic_id
      LEFT JOIN pm_planning.write_intents i ON i.epic_id=e.id AND i.target='tracker_epic' AND i.publisher='incremental'
      WHERE m.project_id=$1`,[projectId]);
    if(rows.some(row=>row.publication_started))
      throw Error('Epic Review cannot be regenerated once OpenProject delivery has started or an Epic is linked.');
    if(!(await listScanSources(db,projectId)).length)
      throw Error('Approve and export documentation before regenerating Epics.');
    const intents=rows.flatMap(row=>row.intent_id?[row.intent_id]:[]);
    const epics=rows.flatMap(row=>row.epic_id?[row.epic_id]:[]);
    await db.query('DELETE FROM pm_planning.doc_epic_map WHERE project_id=$1',[projectId]);
    if(intents.length){
      await db.query(`DELETE FROM pm_planning.event_outbox WHERE project_id=$1 AND topic='epic_create'
        AND body->>'intentId'=ANY($2::text[])`,[projectId,intents]);
      await db.query('DELETE FROM pm_planning.write_intents WHERE project_id=$1 AND id=ANY($2::uuid[])',[projectId,intents]);
      await db.query('DELETE FROM pm_planning.epics WHERE project_id=$1 AND id=ANY($2::uuid[])',[projectId,epics]);
    }
    const {rows:[reset]}=await db.query(`INSERT INTO pm_workspace.events(project,actor,action,detail)
      VALUES ($1,$2,'Cleared Epic review queue',$3) RETURNING id`,
    [projectId,actor,{reviews:rows.length,cancelledDeliveries:intents.length}]);
    return {scanReset:reset.id};
  });
}

async function listProposals(pool,projectId){
  const {rows}=await pool.query(`SELECT m.source_page_id,m.initiative_key,m.source_hash,m.proposal,m.status,
    m.epic_id,m.decision_by,e.state AS epic_state,i.id AS intent_id,e.tracker_wp_id,
    ${publicationStarted} AS publication_started
    FROM pm_planning.doc_epic_map m LEFT JOIN pm_planning.epics e ON e.id=m.epic_id
    LEFT JOIN pm_planning.write_intents i ON i.epic_id=e.id AND i.target='tracker_epic' AND i.publisher='incremental'
    WHERE m.project_id=$1 ORDER BY m.source_page_id,m.initiative_key`,[projectId]);
  return rows.map(row=>({...row,status:row.proposal.reviewDisposition?.archived?'archived':row.status,
    proposalHash:reviewHash(row.proposal)}));
}

async function listScanSources(pool,projectId){
  const {rows:[project]}=await pool.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId]);
  if(!project)throw Error('Unknown project');
  return [...new Set(approvedSources(project).filter(source=>source.text?.trim()).map(source=>source.id))];
}

async function recordEpicScan(pool,projectId,{sourceIds,completed,epoch,actor,scanReset},outline){
  if(!actor||!Array.isArray(sourceIds)||!Number.isSafeInteger(completed)||completed<1||completed>sourceIds.length)
    throw Error('A completed documentation scan is required');
  await transact(pool,async db=>{
    assertMode(await lockProjectMode(db,projectId),'incremental',epoch);
    if(scanReset!==undefined&&scanReset!==await scanGeneration(db,projectId))
      throw Error('Epic Review was reset. Start a new documentation scan.');
    const current=await listScanSources(db,projectId);
    if(hash([...current].sort())!==hash([...sourceIds].sort()))
      throw Error('Approved documentation changed during the scan. Scan it again.');
    await db.query(`INSERT INTO pm_workspace.events(project,actor,action,detail)
      SELECT $1,$2,'Completed Epic documentation scan',$3
      WHERE 'Completed Epic documentation scan' IS DISTINCT FROM (SELECT action FROM pm_workspace.events
        WHERE project=$1 AND action IN ('Completed Epic documentation scan','Cleared Epic review queue')
        ORDER BY id DESC LIMIT 1)`,
    [projectId,actor,{sourceCount:current.length,completed}]);
  });
  try{
    await transact(pool,async db=>{
      await db.query("SELECT pg_advisory_xact_lock(hashtext('auto-pm-development-plans'))");
      const {rows:[project]}=await db.query('SELECT id,content FROM pm_workspace.features WHERE id=$1',[projectId]);
      const sources=new Map(approvedSources(project).map(source=>[source.id,source]));
      for(const [categoryKey,id] of Object.entries(project.content.documentation?.exports??{})){
        if(id&&!sources.has(id))sources.set(id,{id,categoryKey,url:'/doc/'+id});
      }
      await usingProject(project,()=>organizeEpicClarifications(outline,sources.values()));
    });
  }catch(error){
    return {scanComplete:true,outlineWarning:error.message};
  }
  return {scanComplete:true};
}

async function classifyPage(pool,projectId,{sourceId,initiatives,epoch,includeWarnings,scanReset},outline,analyze=classifyDocument,discover){
  const automatic=initiatives===undefined;
  const warnings=[];
  const response=async db=>{
    const proposals=await listProposals(db,projectId);
    return includeWarnings===true?{proposals,warnings}:proposals;
  };
  if(!automatic&&(!Array.isArray(initiatives)||!initiatives.length||initiatives.length>20||
    new Set(initiatives.map(row=>row.key)).size!==initiatives.length||
    initiatives.some(row=>!row||typeof row.key!=='string'||!/^[\w-]{1,100}$/.test(row.key)||typeof row.title!=='string')))
    throw Error('Provide distinct initiative keys and titles');
  const generation=await scanGeneration(pool,projectId);
  if(scanReset!==undefined&&scanReset!==generation)throw Error('Epic Review was reset. Start a new documentation scan.');
  const {rows:[project]}=await pool.query('SELECT id,content,version FROM pm_workspace.features WHERE id=$1',[projectId]);
  if(!project)throw Error('Unknown project');
  const source=approvedSources(project).find(row=>row.id===sourceId);
  if(!source)throw Error('Use an approved source page');
  if(automatic){
    const {rows:prior}=await pool.query(`SELECT initiative_key,proposal,status,epic_id FROM pm_planning.doc_epic_map
      WHERE project_id=$1 AND source_page_id=$2`,[projectId,sourceId]);
    initiatives=await usingProject(project,()=>require('./epic-discovery.cjs').discoverForPage(source,prior,outline,discover,message=>warnings.push(message)));
    if(!initiatives.length)return response(pool);
  }
  const sourceHash=hash(source.text);
  const available=(await pool.query(`SELECT e.id,coalesce(e.tracker_title,e.epic_key) AS title,
    coalesce((SELECT m.proposal->>'summary' FROM pm_planning.doc_epic_map m WHERE m.epic_id=e.id
      ORDER BY m.updated_at DESC LIMIT 1),e.initiative_key,e.epic_key) AS summary
    FROM pm_planning.epics e WHERE e.project_id=$1 AND e.state='active' ORDER BY e.id LIMIT 100`,
  [projectId])).rows;
  const prepared=[];
  for(const entry of initiatives){
    let plan;
    if(entry.planId&&entry.planUrl&&source.text.includes(entry.sourcePlanLink??entry.planUrl)){
      plan=await linkedDevelopmentPlan(outline,{planId:entry.planId,planUrl:entry.planUrl,collectionId:entry.collectionId,
        initiativeKey:entry.key,sourceUrl:entry.sourceUrl});
      if(entry.sourceUrl!==new URL(source.url,entry.planUrl).href)throw Error('Development plan points to a different source page');
      plan={...plan,sourceUrl:source.url,canonicalSourceUrl:entry.sourceUrl,collectionId:entry.collectionId,projectId,initiativeKey:entry.key};
    }
    prepared.push({key:entry.key,title:entry.title,planUrl:entry.planUrl,plan,
      discoveryEvidence:entry.discoveryEvidence,supersededKey:entry.supersededKey});
  }
  const results=await usingProject(project,()=>analyze({source:{...source,projectId},epics:available,initiatives:prepared}));
  const bindings=new Map(prepared.map(row=>[row.key,row]));
  const reviewRows=async db=>(await db.query(`SELECT source_page_id,initiative_key,proposal,status,epic_id
    FROM pm_planning.doc_epic_map WHERE project_id=$1`,[projectId])).rows;
  const matchInput=item=>{
    const binding=bindings.get(item.key);
    return {...item,discoveredTitle:binding.title,discoveryEvidence:binding.discoveryEvidence,plan:binding.plan};
  };
  const suggestions=automatic?await usingProject(project,async()=>{
    try{return await suggestReviewMatches(results.map(matchInput),await reviewRows(pool));}
    catch(error){
      if(error.code!=='INVALID_MODEL_JSON'&&error.code!=='OLLAMA_TOKEN_REPEAT')throw error;
      return new Map();
    }
  }):new Map();
  return transact(pool,async db=>{
    assertMode(await lockProjectMode(db,projectId),'incremental',epoch);
    if(generation!==await scanGeneration(db,projectId))throw Error('Epic Review was reset during classification');
    const {rows:[current]}=await db.query('SELECT version FROM pm_workspace.features WHERE id=$1',[projectId]);
    if(current.version!==project.version)throw Error('Source changed during Epic classification');
    const reviews=automatic?await reviewRows(db):[];
    for(const item of results){
      const entry=bindings.get(item.key);
      const plan=entry?.plan??null;
      const {rows:[prior]}=await db.query(`SELECT status,epic_id,source_hash,proposal FROM pm_planning.doc_epic_map
        WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3`,
      [projectId,sourceId,entry?.supersededKey??item.key]);
      if(prior?.epic_id||['linked','rejected'].includes(prior?.status))continue;
      if(automatic&&!prior){
        const candidate=matchInput(item);
        const duplicate=matchedReview(reviews,candidate,suggestions.get(item.key));
        if(duplicate){
          if(duplicate.source_page_id!==source.id){
            const amended=withSupportingSource(duplicate.proposal,candidate,source,sourceHash);
            if(amended!==duplicate.proposal){
              await db.query(`UPDATE pm_planning.doc_epic_map SET proposal=$4,updated_at=now()
                WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3`,
              [projectId,duplicate.source_page_id,duplicate.initiative_key,amended]);
              duplicate.proposal=amended;
            }
          }
          continue;
        }
      }
      const proposal={...item,sourceUrl:source.url,plan};
      if(generation!==null)proposal.reviewGeneration=generation;
      if(automatic)proposal.discoveredTitle=entry.title;
      if(prior?.proposal.supportingSources)proposal.supportingSources=prior.proposal.supportingSources;
      if(prior?.proposal.reviewDisposition)proposal.reviewDisposition=prior.proposal.reviewDisposition;
      if(plan&&prior?.source_hash===sourceHash&&prior.proposal.clarification&&
        [prior.proposal.plan,prior.proposal.clarification.originalPlan].some(binding=>
          binding?.id===plan.id&&binding.hash===plan.hash&&binding.revision===plan.revision)&&
        ['key','title','classification','summary','evidence'].every(field=>prior.proposal[field]===proposal[field])&&
        !proposal.proposedMatch)continue;
      if(needsDevelopmentPlan(proposal)&&prior?.source_hash===sourceHash&&prior.proposal.clarification&&prior.proposal.key===item.key){
        if(!prior.proposal.clarification.ready)continue;
        const existing=prior.proposal.plan;
        const revision=await linkedDevelopmentPlan(outline,planBinding(existing,item.key));
        if(revision.hash===existing.hash&&revision.revision===existing.revision)continue;
        proposal.clarification=prior.proposal.clarification;
        await assessProposal(db,outline,{project,source,proposal,
          version:hash([sourceHash,revision.hash,revision.revision]),previousPlan:revision.text});
      }else if(needsDevelopmentPlan(proposal)){
        if(prior?.proposal.key===item.key&&prior.proposal.clarification)
          proposal.clarification=prior.proposal.clarification;
        await assessProposal(db,outline,{project,source,proposal,version:sourceHash,
          outlineDetails:proposal.clarification?.outlineDetails});
      }else if(plan&&!proposal.proposedMatch&&prior?.proposal.key===item.key&&prior.proposal.clarification){
        proposal.clarification={...prior.proposal.clarification,review:null,ready:true,questions:[]};
      }
      if(entry?.discoveryEvidence)proposal.discoveryEvidence=entry.discoveryEvidence;
      if(proposal.plan)delete proposal.plan.text;
      if(entry?.supersededKey)await db.query(`UPDATE pm_planning.doc_epic_map SET initiative_key=$4
        WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3 AND epic_id IS NULL
        AND status NOT IN ('linked','rejected') AND NOT EXISTS (SELECT 1 FROM pm_planning.doc_epic_map
         WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$4)`,[projectId,sourceId,entry.supersededKey,item.key]);
      await db.query(`INSERT INTO pm_planning.doc_epic_map
        (project_id,source_page_id,initiative_key,source_hash,proposal,status)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (project_id,source_page_id,initiative_key) DO UPDATE
        SET source_hash=EXCLUDED.source_hash,proposal=EXCLUDED.proposal,status=EXCLUDED.status,updated_at=now()
        WHERE doc_epic_map.status NOT IN ('linked','rejected') AND doc_epic_map.epic_id IS NULL`,
      [projectId,sourceId,item.key,sourceHash,proposal,proposal.status]);
      if(automatic){
        const existingIndex=reviews.findIndex(row=>row.source_page_id===sourceId&&
          row.initiative_key===(entry.supersededKey??item.key));
        const saved={source_page_id:sourceId,initiative_key:item.key,proposal,status:proposal.status,epic_id:null};
        if(existingIndex<0)reviews.push(saved);
        else reviews[existingIndex]=saved;
      }
    }
    return response(db);
  });
}

const detailsHeading='## Epic clarification answers';
const needsDevelopmentPlan=proposal=>!proposal.proposedMatch&&
  ['new_development','existing_development'].includes(proposal.classification)&&
  (!proposal.plan||(proposal.plan.generated&&!proposal.clarification?.ready));

const planBinding=(plan,initiativeKey)=>({planId:plan.id,collectionId:plan.collectionId,
  sourceUrl:plan.canonicalSourceUrl,planUrl:plan.url,initiativeKey});

async function assessProposal(db,outline,{project,source,proposal,version,outlineDetails='',previousPlan='',consent,autoComplete=false,assess=assessDevelopmentPlan}){
  const clarification=proposal.clarification??{answers:[]};
  const priorAssumptions=(clarification.assumptions??[]).filter(entry=>
    !clarification.answers.some(answer=>answer.question===entry.question)&&!consent?.questions.includes(entry.question));
  const evidence=await planningEvidence(db,project,{key:'epic/'+source.id,
    topic:[proposal.title,proposal.summary].filter(Boolean).join(' '),text:source.text});
  const {questions,markdown,assumptions}=await usingProject(project,()=>assess({
    source,item:proposal,evidence,questions:clarification.questions,answers:clarification.answers,outlineDetails,previousPlan,
    assumptionQuestions:consent?.questions,priorAssumptions,...(autoComplete?{autoComplete}:{}),
  }));
  const provisional=[...priorAssumptions,...(consent?consent.questions.map((question,index)=>({
    question,answer:assumptions[index],actor:consent.actor,at:consent.at,
  })):[])];
  const assumptionHistory=[...(clarification.assumptionHistory??clarification.assumptions??[]),
    ...provisional.slice(priorAssumptions.length)];
  await db.query("SELECT pg_advisory_xact_lock(hashtext('auto-pm-development-plans'))");
  const write=async(kind,text,documentVersion)=>{
    const {text:_,...binding}=await usingProject(project,()=>writeEpicDocument(outline,{
      projectId:project.id,source,item:proposal,kind,
      version:proposal.reviewGeneration?hash([proposal.reviewGeneration,documentVersion]):documentVersion,text,
    }));
    return binding;
  };
  if(questions.length&&!clarification.intake){
    clarification.intake=await write('Epic clarification',[
      'Answer the questions listed in Auto-PM under Work Packages ÃƒÂ¢Ã¢â‚¬Â Ã¢â‚¬â„¢ Epic Review. Paste each question below, followed by your answer.',
      detailsHeading,
    ].join('\n\n'),clarification.resetVersion??hash(source.text));
  }
  const originalPlan=clarification.originalPlan??(proposal.plan&&!proposal.plan.generated?proposal.plan:undefined);
  proposal.clarification={...clarification,questions,ready:!questions.length,assumptions:provisional,assumptionHistory,review:null};
  if(questions.length&&originalPlan)proposal.clarification.originalPlan=originalPlan;
  proposal.status=questions.length?'waiting_for_dev_plan':'in_review';
  const assumptionNote=provisional.length?'\n\n## Provisional model assumptions\n\n'
    +provisional.map(({question,answer})=>'**Open question:** '+question+'\n\n**Draft assumption:** '+answer).join('\n\n'):'';
  proposal.plan=questions.length?null:proposal.plan&&!proposal.plan.generated?proposal.plan:
    await write('Development plan',markdown+assumptionNote,version);
}

async function clarifyEpic(pool,projectId,{sourceId,initiativeKey,proposalHash,answers,assumeMissing,confirmReview,correction,resetChat,note,autoComplete,epoch,actor},outline,assess){
  if(!actor)throw Error('A signed-in reviewer is required');
  if(autoComplete!==undefined&&(autoComplete!==true||answers!==undefined||assumeMissing||confirmReview||correction!==undefined||resetChat||note!==undefined))
    throw Error('Choose auto-completion as the only Epic conversation action');
  if((resetChat!==undefined&&(resetChat!==true||note!==undefined||answers!==undefined||assumeMissing||confirmReview||correction!==undefined))||
    (note!==undefined&&(typeof note!=='string'||!note.trim()||note.length>4000||answers!==undefined||assumeMissing||confirmReview||correction!==undefined)))
    throw Error('Choose one Epic conversation action');
  if((assumeMissing!==undefined&&assumeMissing!==true)||(confirmReview!==undefined&&confirmReview!==true)||
    (confirmReview&&(assumeMissing||answers!==undefined||correction!==undefined))||
    (correction!==undefined&&(assumeMissing||answers!==undefined||!correction||
      typeof correction.question!=='string'||typeof correction.answer!=='string'||
      !correction.answer.trim()||correction.answer.length>4000)))
    throw Error('Explicitly confirm one Epic planning action');
  if(answers!==undefined&&(!Array.isArray(answers)||answers.length>5||
    answers.some(answer=>typeof answer!=='string'||answer.length>4000)))
    throw Error('Provide up to 4,000 characters per Epic answer');
  return transact(pool,async db=>{
    assertMode(await lockProjectMode(db,projectId),'incremental',epoch);
    const {rows:[row]}=await db.query(`SELECT * FROM pm_planning.doc_epic_map
      WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3 FOR UPDATE`,[projectId,sourceId,initiativeKey]);
    if(!row||reviewHash(row.proposal)!==proposalHash)throw Error('Epic proposal changed; reload the current questions');
    const proposal=row.proposal;
    const clarification=proposal.clarification;
    const needsPlan=needsDevelopmentPlan(proposal);
    const canStartReview=Boolean(proposal.plan&&!proposal.clarification&&row.status==='in_review');
    const canCorrect=clarification?.assumptions?.some(entry=>entry.question===correction?.question);
    if(row.epic_id||proposal.proposedMatch||!['new_development','existing_development'].includes(proposal.classification)||
      !['waiting_for_dev_plan','in_review'].includes(row.status)||
      (autoComplete&&!needsPlan)||(!resetChat&&!note&&(confirmReview?needsPlan||row.status!=='in_review':
        correction?!canCorrect:!needsPlan&&!canStartReview)))
      throw Error('This Epic is not awaiting a development plan');
    const {rows:[project]}=await db.query('SELECT id,content FROM pm_workspace.features WHERE id=$1',[projectId]);
    const source=approvedSources(project).find(item=>item.id===sourceId);
    if(!source||hash(source.text)!==row.source_hash)throw Error('Approved source changed; scan it again');
    let outlineDetails='',previousPlan='';
    let consent;
    if(resetChat){
      proposal.plan=clarification?.originalPlan??(proposal.plan?.generated?null:proposal.plan);
      proposal.clarification={answers:[],resetVersion:hash([proposalHash,'reset'])};
      if(proposal.plan)
        previousPlan=(await linkedDevelopmentPlan(outline,planBinding(proposal.plan,initiativeKey))).text;
    }else if(note){
      proposal.clarification={...clarification,answers:[...(clarification?.answers??[]),
        {question:'Additional planning context',answer:note.trim()}]};
      if(proposal.plan){
        previousPlan=(await linkedDevelopmentPlan(outline,planBinding(proposal.plan,initiativeKey))).text;
        if(!proposal.plan.generated)proposal.clarification.originalPlan=proposal.plan;
        proposal.plan=null;
      }
    }else if(confirmReview){
      proposal.clarification={...clarification,questions:[],answers:clarification?.answers??[],ready:true,
        review:{actor,at:new Date().toISOString()}};
    }else if(clarification){
      if(answers!==undefined&&answers.length!==clarification.questions.length)throw Error('Answer the current Epic questions');
      if(clarification.intake){
        const page=await linkedDevelopmentPlan(outline,planBinding(clarification.intake,initiativeKey));
        const lines=page.text.split(/\r?\n/);
        const heading=lines.findIndex(line=>line.trim()===detailsHeading);
        if(heading<0)throw Error('Restore the Epic clarification answers heading in Outline');
        outlineDetails=lines.slice(heading+1).join('\n').trim();
        if(outlineDetails.length>16000)throw Error('Keep the Outline clarification answers within 16,000 characters');
      }
      const submitted=(answers??[]).flatMap((answer,index)=>answer.trim()?
        [{question:clarification.questions[index],answer:answer.trim()}]:[]);
      if(correction)submitted.push({question:correction.question,answer:correction.answer.trim()});
      const outlineHash=hash(outlineDetails);
      if(assumeMissing||autoComplete){
        const answered=new Set(submitted.map(answer=>answer.question));
        const questions=clarification.questions.filter(question=>!answered.has(question));
        if(!questions.length&&!autoComplete)throw Error('There are no remaining Epic questions to fill with assumptions');
        consent={questions,actor,at:new Date().toISOString()};
      }
      if(!consent&&!submitted.length&&(!outlineDetails||outlineHash===clarification.outlineHash))
        throw Error('Enter an answer or add new details under Epic clarification answers in Outline');
      clarification.answers=[...clarification.answers,...submitted];
      clarification.outlineHash=outlineHash;
      if(outlineDetails&&outlineHash!==hash(clarification.outlineDetails??''))
        clarification.outlineDetails=outlineDetails;
      if(clarification.originalPlan)
        previousPlan=(await linkedDevelopmentPlan(outline,planBinding(clarification.originalPlan,initiativeKey))).text;
    }else if(proposal.plan){
      previousPlan=(await linkedDevelopmentPlan(outline,planBinding(proposal.plan,initiativeKey))).text;
    }
    if(assumeMissing&&!consent)throw Error('Review the Epic questions before authorizing assumptions');
    if(!confirmReview)await assessProposal(db,outline,{project,source,proposal,
      version:hash([proposalHash,answers,outlineDetails,assumeMissing??null,correction??null,resetChat??null,note??null,...(autoComplete?[true]:[])]),
      outlineDetails:outlineDetails||(!resetChat?clarification?.outlineDetails:''),
      previousPlan,consent,autoComplete,assess});
    if(confirmReview)proposal.status=row.status;
    await db.query(`UPDATE pm_planning.doc_epic_map SET proposal=$4,status=$5,updated_at=now()
      WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3`,
    [projectId,sourceId,initiativeKey,proposal,proposal.status]);
    return {status:proposal.status,...(confirmReview?{proposalHash:reviewHash(proposal)}:{})};
  });
}

async function decideEpicProposal(pool,projectId,{sourceId,initiativeKey,proposalHash,decision,epicId,actor,epoch},outline){
  if(!actor||!['propose','link','reject','reopen','archive','unarchive'].includes(decision))throw Error('An authenticated Epic review decision is required');
  const {rows:[candidate]}=await pool.query(`SELECT * FROM pm_planning.doc_epic_map
    WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3`,[projectId,sourceId,initiativeKey]);
  if(!candidate||reviewHash(candidate.proposal)!==proposalHash)throw Error('Epic proposal changed; review the current evidence');
  const {proposal}=candidate;
  const dispositionAction=['reject','reopen','archive','unarchive'].includes(decision);
  if(proposal.reviewDisposition?.archived&&decision!=='unarchive')throw Error('This initiative is archived');
  if(decision==='propose'&&!candidate.epic_id&&needsDevelopmentPlan(proposal))
    throw Error('Complete the Epic clarification before proposing it');
  if(decision==='propose'&&!candidate.epic_id&&proposal.clarification?.assumptions?.length&&!proposal.clarification.review)
    throw Error('Review the provisional assumptions before proposing this Epic');
  if(['propose','link'].includes(decision)&&candidate.epic_id==null&&proposal.plan){
    if(decision==='propose'&&!(proposal.classification==='new_development'||
      (proposal.classification==='existing_development'&&!proposal.proposedMatch)))
      throw Error('Only a new initiative or unmatched existing initiative with a verified plan may be proposed');
    if(decision==='propose'){
      const source=await outline('documents.info',{id:sourceId});
      if(source?.id!==sourceId||!source.collectionId||!source.publishedAt||source.archivedAt||source.deletedAt||!source.text?.trim())
        throw Error('A published Outline source page is required to create an Epic');
    }
    const verified=await linkedDevelopmentPlan(outline,{planId:proposal.plan.id,collectionId:proposal.plan.collectionId,
      sourceUrl:proposal.plan.canonicalSourceUrl,planUrl:proposal.plan.url,initiativeKey});
    if(verified.hash!==proposal.plan.hash||verified.revision!==proposal.plan.revision)throw Error('Development plan changed; classify again');
  }
  return transact(pool,async db=>{
    const mode=await lockProjectMode(db,projectId);
    assertMode(mode,'incremental',epoch);
    const {rows:[row]}=await db.query(`SELECT * FROM pm_planning.doc_epic_map
      WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3 FOR UPDATE`,[projectId,sourceId,initiativeKey]);
    if(!row||reviewHash(row.proposal)!==proposalHash)throw Error('Epic proposal changed');
    const disposition=row.proposal.reviewDisposition;
    const identityParts=dispositionAction?[sourceId,initiativeKey,proposalHash,decision]:
      disposition?.revision?[sourceId,initiativeKey,disposition.revision]:[sourceId,initiativeKey];
    if(row.proposal.reviewGeneration)identityParts.push(row.proposal.reviewGeneration);
    const identity=projectId+':epic-review:'+hash(identityParts);
    const fingerprint=hash({proposalHash,decision,epicId:epicId??null,actor});
    const {rows:[prior]}=await db.query('SELECT request_hash,result_ref FROM pm_planning.operations WHERE idempotency_key=$1',[identity]);
    if(prior){
      if(prior.request_hash!==fingerprint)throw Error('Initiative already has a different review decision');
      return prior.result_ref;
    }
    if(dispositionAction){
      const allowed={reject:['in_review','waiting_for_dev_plan'],reopen:['rejected'],
        archive:['in_review','waiting_for_dev_plan','documentation_only','rejected'],unarchive:['rejected']};
      if(row.epic_id||Boolean(disposition?.archived)!==(decision==='unarchive')||!allowed[decision].includes(row.status))
        throw Error('This initiative is not eligible for that action');
      const defaultStatus=row.proposal.classification==='documentation_only'?'documentation_only':
        needsDevelopmentPlan(row.proposal)?'waiting_for_dev_plan':'in_review';
      const status=decision==='reopen'?disposition?.previousStatus??defaultStatus:
        decision==='unarchive'?disposition?.archivedFrom??defaultStatus:'rejected';
      const reviewDisposition={revision:randomUUID()};
      if(decision==='reject')reviewDisposition.previousStatus=row.status;
      if(decision==='archive')Object.assign(reviewDisposition,{archived:true,archivedFrom:row.status,
        previousStatus:disposition?.previousStatus});
      if(decision==='unarchive'&&status==='rejected')
        reviewDisposition.previousStatus=disposition.previousStatus??defaultStatus;
      const updated={...row.proposal,reviewDisposition};
      const operation=randomUUID(),result={decision,initiativeKey,status:decision==='archive'?'archived':status};
      await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,mode_epoch)
        VALUES ($1,$2,'epic_review',$3,$4,'queued',1,$5)`,[operation,projectId,identity,fingerprint,mode.epoch]);
      await db.query(`UPDATE pm_planning.doc_epic_map SET status=$4,proposal=$5,decision_by=$6,updated_at=now()
        WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3`,[projectId,sourceId,initiativeKey,status,updated,actor]);
      await complete(db,projectId,operation,actor,'epic_review',initiativeKey,result);
      return result;
    }
    if(row.status!=='in_review')throw Error('Initiative requires an eligible review proposal');
    const {rows:[workspace]}=await db.query('SELECT content FROM pm_workspace.features WHERE id=$1',[projectId]);
    const source=approvedSources(workspace).find(item=>item.id===sourceId);
    if(!source||hash(source.text)!==row.source_hash)throw Error('Approved source changed; classify again');
    const operation=randomUUID();
    const result={decision,initiativeKey};
    await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,mode_epoch)
      VALUES ($1,$2,'epic_review',$3,$4,'queued',1,$5)`,[operation,projectId,identity,fingerprint,mode.epoch]);
    if(decision==='link'){
      const {rowCount}=await db.query("SELECT id FROM pm_planning.epics WHERE id=$1 AND project_id=$2 AND state='active'",[epicId,projectId]);
      if(!rowCount)throw Error('Choose a verified Epic in this project');
      result.epicId=epicId;
      if(proposal.plan)await db.query(`UPDATE pm_planning.epics SET initiative_key=coalesce(initiative_key,$3),
        source_page_id=coalesce(source_page_id,$4),source_page_url=coalesce(source_page_url,$5),
        dev_plan_page_id=coalesce(dev_plan_page_id,$6),dev_plan_url=coalesce(dev_plan_url,$7),
        dev_plan_hash=coalesce(dev_plan_hash,$8),dev_plan_collection_id=coalesce(dev_plan_collection_id,$9),
        dev_plan_revision=coalesce(dev_plan_revision,$10) WHERE project_id=$1 AND id=$2`,
      [projectId,epicId,initiativeKey,sourceId,proposal.plan.canonicalSourceUrl,proposal.plan.id,proposal.plan.url,
        proposal.plan.hash,proposal.plan.collectionId,proposal.plan.revision]);
    }
    if(decision==='propose'){
      if(process.env.AUTO_PM_EPIC_STRUCTURE==='1')
        throw Error('Approve and synchronize the project-wide Epic structure to create Epics.');
      if(!(proposal.classification==='new_development'||
        (proposal.classification==='existing_development'&&!proposal.proposedMatch))||!proposal.plan)
        throw Error('A verified development plan is required, and an existing Epic match must be reviewed first');
      if(!mode.tracker_project_id)throw Error('Bind the project to OpenProject before proposing an Epic');
      const {rows:[counter]}=await db.query(`UPDATE pm_planning.project_modes SET next_epic_no=greatest(next_epic_no,
        (SELECT coalesce(max(epic_no),0)+1 FROM pm_planning.epics WHERE project_id=$1))+1 WHERE project_id=$1
        RETURNING next_epic_no-1 AS number`,[projectId]);
      result.epicId=randomUUID();
      result.intentId=randomUUID();
      const epicKey=projectId+'-E'+counter.number,marker='auto-pm-key:'+epicKey;
      const subject=String(proposal.title).trim().slice(0,180);
      const types=await require('./project-types.cjs').binding(db,projectId);
      const payload={project_id:Number(mode.tracker_project_id),type_id:types.epic,subject,
        description:[require('./epic-description.cjs').summary(proposal),proposal.plan.canonicalSourceUrl,proposal.plan.url,marker].join('\n\n'),marker};
      await db.query(`INSERT INTO pm_planning.epics
        (id,project_id,epic_no,epic_key,state,origin,tracker_project_id,story_type_id,tracker_title,initiative_key,
         source_page_id,source_page_url,dev_plan_page_id,dev_plan_url,dev_plan_hash,dev_plan_collection_id,dev_plan_revision)
        VALUES ($1,$2,$3,$4,'creating','incremental',$5,$15,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [result.epicId,projectId,counter.number,epicKey,mode.tracker_project_id,subject,initiativeKey,sourceId,proposal.plan.canonicalSourceUrl,
        proposal.plan.id,proposal.plan.url,proposal.plan.hash,proposal.plan.collectionId,proposal.plan.revision,types.story]);
      await db.query(`INSERT INTO pm_planning.write_intents
        (id,operation_id,project_id,epic_id,target,action,resource_key,marker,payload,payload_hash,state,mode_epoch)
        VALUES ($1,$2,$3,$4,'tracker_epic','create',$5,$6,$7,$8,'reserved',$9)`,
      [result.intentId,operation,projectId,result.epicId,epicKey,marker,payload,hash(payload),mode.epoch]);
      await enqueue(db,{operationId:operation,projectId,topic:'epic_create',key:'epic-create:'+result.intentId,
        body:{projectId,intentId:result.intentId}});
    }
    await db.query(`UPDATE pm_planning.doc_epic_map SET status=$4,epic_id=$5,decision_by=$6
      WHERE project_id=$1 AND source_page_id=$2 AND initiative_key=$3`,
    [projectId,sourceId,initiativeKey,decision==='link'?'linked':'in_review',result.epicId??null,actor]);
    await complete(db,projectId,operation,actor,'epic_review',initiativeKey,result);
    return result;
  });
}

async function complete(db,project,operation,actor,action,entity,result){
  await db.query("UPDATE pm_planning.operations SET status='succeeded',finished_at=now(),result_ref=$2 WHERE id=$1",[operation,result]);
  await db.query(`INSERT INTO pm_planning.audit_log(project_id,operation_id,actor_kind,actor_id,action,entity_type,entity_id,after)
    VALUES ($1,$2,'user',$3,$4,'epic',$5,$6)`,[project,operation,actor,action,entity,result]);
}

async function deliverEpic(pool,projectId,intentId,read,create=payload=>gateway('create',payload)){
  const snapshot=async(db,lock=false)=>(await db.query(`SELECT * FROM pm_planning.write_intents
    WHERE id=$1 AND project_id=$2 AND target='tracker_epic' AND publisher='incremental'${lock?' FOR UPDATE':''}`,
  [intentId,projectId])).rows[0];
  const seen=await snapshot(pool);
  if(!seen)throw Error('Unknown Epic intent');
  if(seen.state==='confirmed')return seen.response_meta;
  const payload=seen.payload;
  if(hash(payload)!==seen.payload_hash)throw Error('Epic payload changed');
  if(process.env.AUTO_PM_PLANNING_MULTI_PROJECT==='1'){
    const bound=await require('./planning-setup.cjs').scope(pool,projectId,{incremental:true});
    if(!bound||payload.project_id!==bound.trackerProjectId)throw Error('Epic intent is outside the bound OpenProject destination');
  }
  const binding=await require('./feature-tracker-scope.cjs').parentBinding(pool,projectId);
  if(binding&&binding.trackerProjectId!==payload.project_id)throw Error('Epic publication destination changed.');
  const rows=await inventory(read,payload.project_id);
  const matches=rows.filter(row=>String(row.description?.raw??'').split(/\r?\n/).includes(payload.marker));
  if(matches.length>1)throw Error('Multiple tracker Epics match the intent');
  if(matches[0]&&(!matches[0]._links?.type?.href?.endsWith('/'+payload.type_id)||matches[0]._links?.parent?.href))
    throw Error('Tracker marker belongs to the wrong type or parent');
  const claim=await transact(pool,async db=>{
    const mode=await lockProjectMode(db,projectId);
    const intent=await snapshot(db,true);
    if(!intent||intent.payload_hash!==seen.payload_hash)throw Error('Epic intent changed');
    if(intent.state==='confirmed')return {previous:intent.response_meta};
    if(intent.lease_until&&new Date(intent.lease_until)>new Date())throw Error('Epic intent is already being handled');
    if(!matches.length){
      assertMode(mode,'incremental',intent.mode_epoch);
      if(intent.state!=='reserved')throw Error('Uncertain Epic requires tracker reconciliation');
    }
    const token=randomUUID();
    const state=matches.length?'uncertain':'sending';
    await db.query(`UPDATE pm_planning.write_intents SET state=$2,attempt=attempt+1,owner_token=$3,
      lease_until=${require("./timeout-policy.cjs").sqlExpiry("workspace.epic-lifecycle.lease.1","now()")},send_started_at=coalesce(send_started_at,now()) WHERE id=$1`,
    [intentId,state,token]);
    return {token};
  });
  if(claim.previous)return claim.previous;
  let receipt=matches[0];
  if(!receipt){
    try{receipt=await create(payload);}
    catch(error){
      await pool.query(`UPDATE pm_planning.write_intents SET state='uncertain',owner_token=NULL,lease_until=NULL
        WHERE id=$1 AND state='sending' AND owner_token=$2`,[intentId,claim.token]);
      throw error;
    }
  }
  if(!Number.isSafeInteger(receipt.id)||receipt.id<=0)throw Error('Tracker did not return an Epic identity');
  const verified=(await inventory(read,payload.project_id)).filter(row=>row.id===receipt.id&&
    row._links?.type?.href?.endsWith('/'+payload.type_id)&&!row._links?.parent?.href&&String(row.description?.raw??'').split(/\r?\n/).includes(payload.marker));
  if(verified.length!==1)throw Error('Cannot confirm the created Epic scope or marker');
  return transact(pool,async db=>{
    await lockProjectMode(db,projectId);
    const result={workPackageId:receipt.id,lockVersion:verified[0].lockVersion};
    const updated=await db.query(`UPDATE pm_planning.write_intents SET state='confirmed',external_id=$3,response_meta=$4,
      owner_token=NULL,lease_until=NULL WHERE id=$1 AND owner_token=$2 AND lease_until>now()`,[intentId,claim.token,String(receipt.id),result]);
    if(!updated.rowCount)throw Error('Epic send claim expired');
    await db.query(`UPDATE pm_planning.epics SET state='awaiting_approval',tracker_wp_id=$2,tracker_lock_version=$3
      WHERE id=$1 AND state='creating'`,[seen.epic_id,receipt.id,result.lockVersion]);
    return result;
  });
}

async function approveEpic(pool,projectId,{epicId,epoch,actor},outline,read){
  if(!actor)throw Error('Epic approval needs a signed-in actor');
  const lookup=db=>db.query('SELECT * FROM pm_planning.epics WHERE project_id=$1 AND id=$2',[projectId,epicId]).then(r=>r.rows[0]);
  const epic=await lookup(pool);
  if(!epic||!['awaiting_approval','active'].includes(epic.state)||!epic.dev_plan_page_id)throw Error('Epic needs a confirmed tracker record and linked plan');
  const source=await linkedDevelopmentPlan(outline,{planId:epic.dev_plan_page_id,collectionId:epic.dev_plan_collection_id,
    sourceUrl:epic.source_page_url,planUrl:epic.dev_plan_url,initiativeKey:epic.initiative_key});
  const types=await require('./project-types.cjs').binding(pool,projectId);
  const wp=(await inventory(read,Number(epic.tracker_project_id))).find(row=>row.id===Number(epic.tracker_wp_id));
  if(!wp||!wp._links?.type?.href?.endsWith('/'+types.epic)||wp.lockVersion!==Number(epic.tracker_lock_version)||
    source.hash!==epic.dev_plan_hash||source.revision!==epic.dev_plan_revision)throw Error('Epic or linked plan changed during approval');
  return transact(pool,async db=>{
    assertMode(await lockProjectMode(db,projectId),'incremental',epoch);
    const fresh=await lookup(db);
    if(hash(fresh)!==hash(epic))throw Error('Epic changed during approval');
    const id=randomUUID(),identity=projectId+':epic-approval:'+epicId,result={epicId,state:'active'};
    const inserted=await db.query(`INSERT INTO pm_planning.operations(id,project_id,kind,idempotency_key,request_hash,status,max_attempts,mode_epoch)
      VALUES ($1,$2,'epic_approval',$3,$4,'queued',1,$5) ON CONFLICT DO NOTHING`,[id,projectId,identity,hash({actor,epicId,epoch}),epoch]);
    if(!inserted.rowCount)return result;
    await pinPlanningEvidence(db,projectId,'epic/'+epicId,source.revision,source.text);
    await db.query("UPDATE pm_planning.epics SET state='active' WHERE id=$1",[epicId]);
    await db.query("UPDATE pm_planning.doc_epic_map SET status='linked' WHERE epic_id=$1",[epicId]);
    await complete(db,projectId,id,actor,'approve_epic',epicId,result);
    return result;
  });
}
module.exports={clearEpicReviews,clarifyEpic,listProposals,listScanSources,recordEpicScan,classifyPage,decideEpicProposal,deliverEpic,approveEpic,needsDevelopmentPlan};

'use strict';
// Local substitutions are recorded in the existing authority for each planning
// mode. Historical scope and approval records remain in the split operation.
const {randomUUID}=require('node:crypto');
const {hash}=require('./planning-modes.cjs');
const f=require('./foundation-execution.cjs');
function snapshot(project,wp){
 const state=project.content.foundationExecution;if(!state)return null;
 const node=state.nodes.find(n=>Number(n.receipt?.trackerId)===wp);
 if(!node||!node.executable||node.superseded)throw Error('A current executable Foundation-owned story is required');
 if(node.id===state.root||state.nodes.some(n=>n.parent===node.id&&n.executable))throw Error('Split the atomic executable story; a canonical root or executable container cannot be substituted');
 const affected=new Set([node.id,...state.edges.filter(e=>e.hard&&e.producer===node.id).map(e=>e.consumer)]);
 if(state.approvals[node.id]?.provenance!=='human'||state.approvals[node.id]?.revision!==node.revision||!node.receipt?.verified)throw Error('Current human-approved Foundation scope/publication is required');
 return {kind:'foundation',localId:node.localId||node.id,graphId:node.id,pin:hash({nodes:state.nodes.filter(n=>affected.has(n.id)),edges:state.edges,graphRevision:state.graphRevision,epoch:state.epoch,approvals:Object.fromEntries(Object.entries(state.approvals).filter(([id])=>affected.has(id)))}),before:{nodes:state.nodes,edges:state.edges,approvals:state.approvals,graphRevision:state.graphRevision},epoch:state.epoch};
}
async function inspect(db,project,wp){
 const foundation=snapshot(project,wp);if(foundation)return foundation;
 const proposal=(await db.query("SELECT t.local_id,t.run,r.revision,parent.revision AS parent_revision FROM pm_proposal.receipts t JOIN pm_proposal.runs r ON r.id=t.run JOIN pm_proposal.runs parent ON parent.id=r.parent WHERE r.project=$1 AND parent.project=$1 AND t.tracker_id=$2 AND t.state='confirmed' AND r.state='complete' AND r.approval->>'revision'=r.revision AND parent.approval->>'revision'=parent.revision ORDER BY t.run LIMIT 2",[project.id,wp])).rows;
 if(proposal.length===1)return {kind:'proposal',localId:proposal[0].local_id,runId:proposal[0].run,pin:hash(proposal[0])};
 const incremental=(await db.query(`SELECT s.id,s.epic_id,s.story_key,p.id AS plan_id,p.version,p.source_hash,m.epoch
  FROM pm_planning.stories s JOIN pm_planning.story_plan_items i ON i.story_id=s.id
  JOIN pm_planning.story_plans p ON p.id=i.plan_id JOIN pm_planning.project_modes m ON m.project_id=s.project_id
  JOIN pm_planning.story_approvals a ON a.plan_id=p.id AND a.story_id=s.id AND a.approved_item_hash=i.item_hash
  WHERE s.project_id=$1 AND s.tracker_wp_id=$2 AND s.state='created' AND p.status='approved' AND m.mode='incremental' AND NOT m.draining`,[project.id,wp])).rows;
 if(incremental.length!==1)throw Error('A unique current approved planning authority is required for a local substitution');
 const row=incremental[0];return {kind:'incremental',localId:row.id,epicId:row.epic_id,planId:row.plan_id,version:row.version,epoch:row.epoch,pin:hash(row)};
}
function revision(node,edges){const {receipt,integration,closed,revision,localId,...scope}=node;return f.hash({version:'foundation-scope-v1',scope,hardPrerequisites:edges.filter(e=>e.hard&&e.consumer===node.id).sort((a,b)=>f.hash(a).localeCompare(f.hash(b)))});}
function prepareFoundation(project,authority,stories,proposalHash){
 const state=structuredClone(project.content.foundationExecution),original=state.nodes.find(n=>n.id===authority.graphId),first=stories[0].localId,last=stories.at(-1).localId;
 const replacements=stories.map(s=>{const node={...original,id:s.localId,localId:s.localId,title:s.title,scope:s.scope.join('\n'),exclusions:s.exclusions,groomingQuestions:[],uncertainty:[],verificationCondition:s.verificationCondition,splitOperation:proposalHash,obligationCoverage:s.factIds};for(const key of ['receipt','integration','closed','approvedCriteria','taskPlanHash','revision'])delete node[key];return node;});
 const edges=state.edges.map(e=>e.hard?{...e,producer:e.producer===original.id?last:e.producer,consumer:e.consumer===original.id?first:e.consumer}:e);
 for(let i=1;i<replacements.length;i++)edges.push({producer:replacements[i-1].id,consumer:replacements[i].id,hard:true,type:'integration',evidence:{reference:proposalHash,revision:proposalHash,reason:'Confirmed sequential delivery substitution'}});
 for(const node of replacements){for(const edge of edges.filter(e=>e.hard&&e.consumer===node.id)){const producer=replacements.find(n=>n.id===edge.producer);if(producer?.revision)edge.evidence={...edge.evidence,reference:producer.id,revision:producer.revision,reason:'Confirmed local substitution: '+edge.evidence.reason};}node.revision=revision(node,edges);}
 // Rebind only replaced producer identities. Other historical prerequisite
 // evidence stays intact; no wider graph or approval refresh is performed.
 for(const edge of edges.filter(e=>e.hard&&replacements.some(n=>n.id===e.producer))){const producer=replacements.find(n=>n.id===edge.producer);edge.evidence={...edge.evidence,reference:producer.id,revision:producer.revision,reason:'Confirmed local substitution: '+edge.evidence.reason};}
 const affected=state.nodes.filter(n=>edges.some(e=>e.hard&&e.consumer===n.id&&replacements.some(s=>s.id===e.producer)));
 for(const node of affected){if(node.integration?.accepted)throw Error('An already integrated dependent requires explicit reconciliation before its prerequisite can be substituted');node.revision=revision(node,edges);}
 Object.assign(original,{executable:false,superseded:true,supersededBy:replacements.map(n=>n.id)});original.revision=revision(original,edges);
 state.nodes.push(...replacements);state.edges=edges;state.graphRevision=f.graph(project.id,state.nodes,edges);
 return {state,replacementRevisions:Object.fromEntries(replacements.map(n=>[n.id,n.revision])),metadataChanges:affected.filter(n=>n.receipt).map(n=>({trackerId:n.receipt.trackerId,nodeId:n.id,revision:n.revision,before:authority.before.nodes.find(old=>old.id===n.id).receipt.baseline}))};
}
async function incrementalCommit(db,project,state){
 const p=state.proposal,a=p.authority;
 const epic=(await db.query('SELECT * FROM pm_planning.epics WHERE id=$1 AND project_id=$2 FOR UPDATE',[a.epicId,project.id])).rows[0];
 const plan=(await db.query("SELECT * FROM pm_planning.story_plans WHERE id=$1 AND status='approved' FOR UPDATE",[a.planId])).rows[0];if(!epic||!plan)throw Error('Current incremental planning approval changed');
 const items=(await db.query(`SELECT i.*,s.story_key,a.id AS approval_id,a.approved_by,a.approved_at,a.dependency_override,a.missing_dependency_keys,a.blocked_override,a.override_reason,a.approved_item_hash
 FROM pm_planning.story_plan_items i JOIN pm_planning.stories s ON s.id=i.story_id LEFT JOIN pm_planning.story_approvals a ON a.plan_id=i.plan_id AND a.story_id=i.story_id WHERE i.plan_id=$1 ORDER BY i.seq`,[plan.id])).rows;
 const original=items.find(i=>i.story_id===a.localId);if(!original)throw Error('Original is absent from its current incremental plan');
 const oldEdges=(await db.query('SELECT * FROM pm_planning.story_plan_dependencies WHERE plan_id=$1',[plan.id])).rows;
 const keyById=new Map(items.map(i=>[i.story_id,i.story_key]));
 let next=BigInt(epic.next_story_no);for(const [index,s]of p.stories.entries()){
  const receipt=state.receipts.replacements[index],number=String(next++),key=epic.tracker_wp_id+'-S'+number.padStart(3,'0');keyById.set(s.localId,key);
  await db.query(`INSERT INTO pm_planning.stories(id,project_id,epic_id,number,story_key,state,origin,tracker_wp_id,tracker_lock_version,first_created_at) VALUES($1,$2,$3,$4,$5,'created','incremental',$6,$7,now())`,[s.localId,project.id,epic.id,number,key,receipt.id,receipt.baseline.lockVersion]);
 }
 await db.query('UPDATE pm_planning.epics SET next_story_no=$2,updated_at=now() WHERE id=$1',[epic.id,String(next)]);
 await db.query("UPDATE pm_planning.stories SET state='superseded',tracker_lock_version=$2,updated_at=now() WHERE id=$1",[a.localId,state.receipts.original.baseline.lockVersion]);
 await db.query("UPDATE pm_planning.story_plans SET status='superseded',updated_at=now() WHERE id=$1",[plan.id]);
 const planId=randomUUID();await db.query(`INSERT INTO pm_planning.story_plans(id,project_id,epic_id,version,status,source_manifest,source_hash,feedback,base_plan_id,operation_id,created_by) VALUES($1,$2,$3,$4,'approved',$5,$6,$7,$8,$9,$10)`,[planId,project.id,epic.id,String(BigInt(plan.version)+1n),JSON.stringify(plan.source_manifest),plan.source_hash,'Confirmed local story substitution '+p.hash,plan.id,state.id,state.confirmation.actor]);
 const replacementItems=p.stories.map(s=>({...original,story_id:s.localId,proposed_title:s.title,proposed_statement:[...s.scope,'Excluded: '+s.exclusions.join('; '),'Verification: '+s.verificationCondition].join('\n'),readiness:'ready',missing_info:null,item_hash:hash(s),locked:true,state_at_version:'created',approval_id:null}));
 const current=items.flatMap(i=>i.story_id===a.localId?replacementItems:[i]);
 const first=p.stories[0].localId,last=p.stories.at(-1).localId,edges=oldEdges.map(e=>({story_id:e.story_id===a.localId?first:e.story_id,depends_on_story_id:e.depends_on_story_id===a.localId?last:e.depends_on_story_id}));
 for(let i=1;i<p.stories.length;i++)edges.push({story_id:p.stories[i].localId,depends_on_story_id:p.stories[i-1].localId});
 for(const [index,i]of current.entries()){
  const previousApproval=!!i.approval_id,nextHash=require('./incremental-planning.cjs').signature({title:i.proposed_title,statement:i.proposed_statement,dependsOn:edges.filter(e=>e.story_id===i.story_id).map(e=>keyById.get(e.depends_on_story_id))});
  if(i.item_hash!==nextHash){i.confirmedSplitApproval=previousApproval||p.stories.some(s=>s.localId===i.story_id);i.approval_id=null;i.item_hash=nextHash;}
  await db.query(`INSERT INTO pm_planning.story_plan_items(plan_id,story_id,project_id,epic_id,seq,proposed_title,proposed_statement,readiness,missing_info,source_doc_ids,item_hash,locked,state_at_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,[planId,i.story_id,project.id,epic.id,index+1,i.proposed_title,i.proposed_statement,i.readiness,i.missing_info,JSON.stringify(i.source_doc_ids),i.item_hash,i.locked,i.state_at_version]);
  if(i.approval_id||i.confirmedSplitApproval||p.stories.some(s=>s.localId===i.story_id))await db.query(`INSERT INTO pm_planning.story_approvals(id,project_id,plan_id,story_id,approved_by,source,carried_from_approval_id,dependency_override,missing_dependency_keys,blocked_override,override_reason,approved_item_hash,operation_id,approved_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[randomUUID(),project.id,planId,i.story_id,i.approval_id?i.approved_by:state.confirmation.actor,i.approval_id?'carried_forward':'ui',i.approval_id||null,previousApproval?i.dependency_override:false,JSON.stringify(previousApproval?i.missing_dependency_keys:[]),previousApproval?i.blocked_override:false,previousApproval?i.override_reason:null,i.item_hash,state.id,i.approval_id?i.approved_at:new Date().toISOString()]);
 }
 for(const e of edges)await db.query('INSERT INTO pm_planning.story_plan_dependencies(plan_id,story_id,depends_on_story_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[planId,e.story_id,e.depends_on_story_id]);
 // Retire only current relation receipts involving the original. The operation
 // retains their before-image and native deletion receipts for audit/recovery.
 await db.query('DELETE FROM pm_planning.story_relations WHERE project_id=$1 AND (story_id=$2 OR depends_on_story_id=$2)',[project.id,a.localId]);
 await db.query('UPDATE pm_planning.story_relations SET originating_plan_id=$3 WHERE project_id=$1 AND epic_id=$2 AND originating_plan_id=$4',[project.id,epic.id,planId,plan.id]);
 const nativeByLocal=new Map(p.stories.map((s,i)=>[s.localId,state.receipts.replacements[i].id]));
 for(const e of edges.filter(e=>p.stories.some(s=>s.localId===e.story_id||s.localId===e.depends_on_story_id))){const ids=(await db.query('SELECT id,tracker_wp_id FROM pm_planning.stories WHERE id=ANY($1::uuid[])',[[e.story_id,e.depends_on_story_id]])).rows;const byLocal=new Map(ids.map(s=>[s.id,Number(s.tracker_wp_id)]));for(const [k,v]of nativeByLocal)byLocal.set(k,v);const receipt=state.receipts.relations.find(r=>r.from===byLocal.get(e.depends_on_story_id)&&r.to===byLocal.get(e.story_id));if(!receipt)throw Error('Incremental prerequisite receipt is missing');await db.query(`INSERT INTO pm_planning.story_relations(id,project_id,epic_id,story_id,depends_on_story_id,originating_plan_id,state,tracker_relation_id) VALUES($1,$2,$3,$4,$5,$6,'applied',$7)`,[randomUUID(),project.id,epic.id,e.story_id,e.depends_on_story_id,planId,receipt.relationId]);}
 state.authorityReceipt={kind:'incremental',planId,previousPlanId:plan.id};
}
async function commit(db,project,state){
 const p=state.proposal;if(p.authority?.kind==='incremental')return incrementalCommit(db,project,state);
 if(p.authority?.kind!=='foundation')return;
 const prepared=p.authority.prepared,s=structuredClone(project.content.foundationExecution),now=Date.now();
 const changed=new Set([p.authority.graphId,...prepared.metadataChanges.map(change=>change.nodeId)]);s.nodes=s.nodes.map(node=>changed.has(node.id)?structuredClone(prepared.state.nodes.find(n=>n.id===node.id)):node).concat(prepared.state.nodes.filter(node=>p.stories.some(story=>story.localId===node.id)));s.edges=structuredClone(prepared.state.edges);s.graphRevision=prepared.state.graphRevision;
 const original=s.nodes.find(n=>n.id===p.authority.graphId);original.receipt={...original.receipt,baseline:state.receipts.original.baseline,revision:original.revision,lockVersion:state.receipts.original.baseline.lockVersion,verified:true};
 for(const [index,story]of p.stories.entries()){const node=s.nodes.find(n=>n.id===story.localId),receipt=state.receipts.replacements[index];node.receipt={trackerId:receipt.id,revision:node.revision,lockVersion:receipt.baseline.lockVersion,baseline:receipt.baseline,verified:true,at:now};s.approvals[node.id]={packageId:node.id,revision:node.revision,actor:state.confirmation.actor,provenance:'human',at:now,splitOperation:state.id};}
 for(const patch of prepared.metadataChanges){const node=s.nodes.find(n=>n.id===patch.nodeId),receipt=state.receipts.metadata.find(r=>r.id===patch.trackerId);node.receipt={...node.receipt,baseline:receipt.baseline,revision:node.revision,lockVersion:receipt.baseline.lockVersion,verified:true};s.approvals[node.id]={...s.approvals[node.id],revision:node.revision,actor:state.confirmation.actor,provenance:'human',at:now,splitOperation:state.id};}
 s.approvals[original.id]={...s.approvals[original.id],revision:original.revision,actor:state.confirmation.actor,provenance:'human',at:now,splitOperation:state.id};
 const removed=new Set(p.changes.remove.map(e=>e.id));s.managedRelations=(s.managedRelations||[]).filter(r=>!removed.has(r.id)).concat(state.receipts.relations.map(r=>({from:r.from,to:r.to,id:r.relationId,type:r.type||'blocks'})));
 if(!state.receipts.protection?.verified)throw Error('Foundation metadata protection must verify before completing the substitution');s.migration.protection=state.receipts.protection;
 for(const node of s.nodes.filter(n=>n.id===original.id||p.stories.some(story=>story.localId===n.id)||prepared.metadataChanges.some(patch=>patch.nodeId===n.id)))s.migration.receipts[node.id]=structuredClone(node.receipt);
 s.migration.journal.push({action:'confirmed-local-story-substitution',operationId:state.id,proposalHash:p.hash,at:now,previousGraphRevision:p.authority.before.graphRevision,graphRevision:s.graphRevision});
 project.content.foundationExecution=s;state.authorityReceipt={kind:'foundation',graphRevision:s.graphRevision,epoch:s.epoch};
}
function authorize(project,actor){if(!project.content.foundationExecution)return;const roles=project.content.foundationExecution.roles||{};if(!['owner','backup','administrator'].some(role=>roles[role]?.id===actor))throw Error('An assigned Foundation scope owner, backup or administrator must confirm this substitution');}
module.exports={inspect,prepareFoundation,commit,revision,authorize};

async function delivery(db,projectId){
 const mode=(await db.query('SELECT mode FROM pm_planning.project_modes WHERE project_id=$1',[projectId])).rows[0];if(mode?.mode!=='incremental')return null;
 const rows=(await db.query(`SELECT s.id,s.tracker_wp_id,s.state,s.epic_id,p.id AS run_id,p.version,i.proposed_title,i.proposed_statement,i.item_hash,a.approved_item_hash
 FROM pm_planning.story_plans p JOIN pm_planning.story_plan_items i ON i.plan_id=p.id JOIN pm_planning.stories s ON s.id=i.story_id
 LEFT JOIN pm_planning.story_approvals a ON a.plan_id=p.id AND a.story_id=s.id WHERE p.project_id=$1 AND p.status='approved' AND s.state='created'`,[projectId])).rows;
 const nativeEdges=(await db.query(`SELECT d.story_id,d.depends_on_story_id FROM pm_planning.story_plan_dependencies d JOIN pm_planning.story_plans p ON p.id=d.plan_id WHERE p.project_id=$1 AND p.status='approved'`,[projectId])).rows;
 const nodes=rows.map(r=>({id:r.id,projectId,kind:'feature',executable:true,title:r.proposed_title,outcome:r.proposed_statement,scope:r.proposed_statement,revision:r.item_hash,runId:r.run_id,epicId:r.epic_id,requirementIds:[],references:[],incrementalApproved:r.approved_item_hash===r.item_hash,incrementalPublished:!!r.tracker_wp_id,receipt:{trackerId:Number(r.tracker_wp_id),verified:true}})),edges=nativeEdges.map(e=>({producer:e.depends_on_story_id,consumer:e.story_id,hard:true,type:'integration',evidence:{reference:e.depends_on_story_id,revision:nodes.find(n=>n.id===e.depends_on_story_id)?.revision||'pending',reason:'Current approved incremental prerequisite'}}));
 const validation={nodes,edges,revision:hash([nodes,edges]),findings:[],executable:true};return {validation,plans:[...new Set(rows.map(r=>r.run_id))].map(id=>({id,revision:rows.find(r=>r.run_id===id).version}))};
}
module.exports.delivery=delivery;

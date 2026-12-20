'use strict';
const {renderDiagram}=require('../diagram-validation.cjs');
const {hash}=require('../planning-modes.cjs');
const text=value=>typeof value==='string'?value:JSON.stringify(value,null,2);
const section=(title,value)=>'## '+title+'\n\n'+(typeof value==='string'?value:Array.isArray(value)&&value.every(v=>typeof v==='string')?value.map(v=>'- '+v).join('\n'):'```json\n'+JSON.stringify(value,null,2)+'\n```')+'\n\n';
const rendererVersion=3;
const label=value=>String(value).replace(/[^A-Za-z0-9 _.-]/g,' ').slice(0,100);
async function render(manifest){
 const ids=new Map(manifest.components.map((c,i)=>[c.id,'C'+i]));
 const diagramId=require('./publication.cjs').stableId(manifest.projectId+':'+manifest.manifestVersion+':components');
 const graph=['%% auto-diagram id='+diagramId,'flowchart TD',...manifest.components.map(c=>ids.get(c.id)+'['+label(c.name)+']'),
  ...manifest.dataFlows.map(f=>ids.get(f.from)+' -->|'+label(f.description)+'| '+ids.get(f.to))].join('\n');
 await renderDiagram(graph); // Existing renderer, no new diagram engine.
 const sequenceId=require('./publication.cjs').stableId(manifest.projectId+':'+manifest.manifestVersion+':sequence');
 const sequence=['%% auto-diagram id='+sequenceId,'sequenceDiagram',...manifest.components.map(c=>'participant '+ids.get(c.id)+' as '+label(c.name)),
 ...manifest.dataFlows.slice(0,12).map(f=>ids.get(f.from)+'->>'+ids.get(f.to)+': '+label(f.description))].join('\n');
 if(manifest.dataFlows.length)await renderDiagram(sequence);
 const header='Manifest version: '+manifest.manifestVersion+'\n\nManifest hash: '+hash(manifest)+'\n\n';
 const pages={
  'Foundation':header+section('Objectives',manifest.objectives)+section('Constraints',manifest.constraints)+section('Current state and evidence',manifest.evidence)+section('Target architecture',manifest.targetArchitecture)+section('Unresolved uncertainties',manifest.uncertainties),
  'System Architecture':header+section('Components and boundaries',manifest.components)+section('Data flows and integrations',manifest.dataFlows)+'## Component and data flow diagram\n\n```mermaid\n'+graph+'\n```\n\n'+section('Runtimes and storage', [...manifest.runtimes,...manifest.databases]),
  'Engineering Standards':header+section('Repository structure and engineering standards',manifest.repositoryStructure)+section('Build, test, lint and migration commands',manifest.commands)+section('Foundation requirements',manifest.foundationRequirements),
  'Deployment and Operations':header+section('Infrastructure and deployment',manifest.infrastructure)+section('Environments',manifest.environments)+section('Authentication',manifest.authentication)+section('Authorization',manifest.authorization)+section('Secret references',manifest.secretReferences)+section('Logging, tracing and observability',manifest.observability),
  'Acceptance Criteria':header+section('Mandatory and optional checks',manifest.acceptanceCriteria)+section('Expected results and readiness targets',manifest.targets)+section('Evidence and required remediation',manifest.foundationRequirements.map(r=>({id:r.id,discovery:r.discovery,evidence:r.evidenceIds,remediation:r.remediation}))),
  'Stack Manifest':header+'```json\n'+JSON.stringify(manifest,null,2)+'\n```\n',
 };
 if(manifest.dataFlows.length)pages['Significant Interactions']=header+'## Architecture interaction sequence\n\n```mermaid\n'+sequence+'\n```\n';
 for(const decision of manifest.decisions)pages[manifest.patternBinding?.decisionId===decision.id?'ADR-'+String(manifest.patternBinding.adrNumber).padStart(3,'0')+' Architecture pattern':'ADR '+decision.id+' '+decision.title]=header+section('Decision',decision.choice)+section('Rationale',decision.rationale)+section('Alternatives and trade-offs',decision.alternatives)+section('Affected components',decision.componentIds);
 if(manifest.patternBinding)pages['Architecture Profile']=header+section('Binding decision',manifest.patternBinding.decisionId)+section('Selected profile',manifest.patternBinding.selectedProfileId)+section('Pinned inputs and obligations',manifest.patternBinding);
 return {rendererVersion,manifestVersion:manifest.manifestVersion,manifestHash:hash(manifest),pages,diagrams:[{id:diagramId,type:'flowchart',mermaid:graph,validated:true},...(manifest.dataFlows.length?[{id:sequenceId,type:'sequenceDiagram',mermaid:sequence,validated:true}]:[])]};
}
module.exports={render,rendererVersion};

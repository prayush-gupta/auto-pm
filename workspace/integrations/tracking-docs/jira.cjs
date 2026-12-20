'use strict';
const {adapter,id,field,check,record,markerText,verifyFields,same,bounded,reject}=require('./common.cjs');

function adf(value){
 return {version:1,type:'doc',content:bounded(value).split('\n').map(line=>({type:'paragraph',content:line?[{type:'text',text:line}]:[]}))};
}
function readAdf(value){
 if(!value)return {content:''};
 const supported=value.type==='doc'&&Array.isArray(value.content)&&value.content.every(p=>p.type==='paragraph'&&(p.content||[]).every(n=>n.type==='text'&&!n.marks?.length));
 if(!supported)return {content:'',partial:true};
 return {content:value.content.map(p=>(p.content||[]).map(n=>n.text).join('')).join('\n')};
}
function jira(cloud){
 return adapter({
  id:'tracking.jira-'+(cloud?'cloud':'datacenter'),label:cloud?'Jira Cloud':'Jira Data Center',
  edition:cloud?'REST v3':'Data Center 10.x REST v2 (PAT)',dimension:'tracking',
  extra:[...(cloud?[field('account','Atlassian account email',true)]:[]),field('project','Jira project key',true),
   field('epicType','Epic issue type ID'),field('storyType','Story issue type ID'),field('taskType','Task issue type ID'),
   field('requiredFields','Required create fields (JSON object)'),...(!cloud?[field('epicLinkField','Epic Link customfield ID')]:[])],
  capabilities:{nativeParents:true,nativeDependencies:true,polling:true,nativeRevision:false,contentFormat:cloud?'ADF plain paragraphs':'Jira text'},
  client(request,r,ctx){
   const root=cloud?'/rest/api/3':'/rest/api/2';
   const project=String(r.project||'');
   if(r.project&&!/^[A-Z][A-Z0-9_]{0,79}$/.test(project))reject('INVALID_PROJECT','Enter the Jira project key.');
   const issue=input=>root+'/issue/'+id(input.externalId);
   const content=value=>cloud?adf(value):bounded(value);
   const decode=value=>cloud?readAdf(value):{content:value||''};
   const map=row=>{
    const f=row.fields;
    check(f?.project?.key===project);
    return record(row,row.id,f.updated,{key:row.key,title:f.summary,...decode(f.description),status:String(f.status.id),
     parentId:f.parent?String(f.parent.id):undefined,links:f.issuelinks||[],
     url:new URL('browse/'+id(row.key),ctx.connection.baseUrl).href});
   };
   const select='project,summary,description,updated,status,parent,issuelinks'+(!cloud&&/^customfield_\d+$/.test(r.epicLinkField||'')?','+r.epicLinkField:'');
   const list=async input=>{
    const query={jql:'project = "'+project+'" ORDER BY created DESC',fields:select,maxResults:50,
     ...(cloud?(input.cursor?{nextPageToken:input.cursor}:{}):{startAt:input.offset||0})};
    return (await request('GET',root+(cloud?'/search/jql':'/search'),undefined,query)).issues.map(map);
   };
   const get=async input=>{
    const row=await request('GET',issue(input),undefined,{fields:select});
    const result=map(row);
    if(!cloud&&row.fields[r.epicLinkField])result.epicKey=row.fields[r.epicLinkField];
    return result;
   };
   const listComments=async input=>{
    await get(input);
    return (await request('GET',issue(input)+'/comment',undefined,{maxResults:50,orderBy:'-created'})).comments
     .map(row=>record(row,row.id,row.updated||row.created,decode(row.body)));
   };
   const fieldsFor=(work,description)=>({...(work.title===undefined?{}:{summary:bounded(work.title,255)}),
    ...(description===undefined?{}:{description:content(description)})});
   return {
    probe:async()=>({accountId:(await request('GET',root+'/myself')).accountId}),
    async validate(){
     const selected=await request('GET',root+'/project/'+id(project));check(selected.key===project);
     const types=[];
     for(const type of new Set([r.epicType,r.storyType,r.taskType].filter(Boolean))){
      check(selected.issueTypes?.some(t=>same(t.id,type)));
      const meta=cloud?await request('GET',root+'/issue/createmeta/'+id(project)+'/issuetypes/'+id(type)):
       await request('GET',root+'/issue/createmeta',undefined,{projectKeys:project,issuetypeIds:type,expand:'projects.issuetypes.fields'});
      const entries=cloud?(meta.fields||meta.values||[]):Object.entries(meta.projects?.[0]?.issuetypes?.[0]?.fields||{}).map(([key,value])=>({key,...value}));
      types.push({type,requiredFields:entries.filter(f=>f.required&&!f.hasDefaultValue).map(f=>({id:f.fieldId||f.key,name:f.name}))});
     }
     return {name:selected.name,types};
    },
    listWork:list,getWork:get,listComments,
    hasMarker:(item,marker)=>item.content.includes(marker),
    async findCreated(input,marker){return (await list(input)).find(item=>item.content.includes(marker));},
    async createWork({work},{marker}){
     const type=r[work.kind+'Type'];if(!type)reject('WORK_KIND','Configure a Jira issue type for this work kind.');
     let configured={};
     if(r.requiredFields){
      try{configured=JSON.parse(r.requiredFields);}catch{reject('INVALID_FIELDS','Required Jira fields must be a JSON object.');}
      if(!configured||Array.isArray(configured)||typeof configured!=='object'||Object.keys(configured).some(k=>!/^customfield_\d+$|^priority$|^components$/.test(k)))
       reject('INVALID_FIELDS','Only Jira custom fields, priority and components can be mapped.');
     }
     const row=await request('POST',root+'/issue',{fields:{...configured,...fieldsFor(work,markerText(work.content,marker)),project:{key:project},issuetype:{id:type}}});
     return {externalId:String(row.id)};
    },
    updateWork(input,{current}){
     if(current.partial&&input.work.content!==undefined)reject('UNMANAGED_CONTENT','The Jira description contains unsupported rich content.');
     return request('PUT',issue(input),{fields:fieldsFor(input.work,input.work.content)});
    },
    async setRelations(input){
     if(input.parentId){
      const parent=await get({externalId:input.parentId});
      if(!cloud&&!/^customfield_\d+$/.test(r.epicLinkField||''))reject('EPIC_LINK_REQUIRED','Configure the Data Center Epic Link field.');
      await request('PUT',issue(input),{fields:cloud?{parent:{id:parent.externalId}}:{[r.epicLinkField]:parent.key}});
     }
     if(input.dependencyId){
      const dependency=await get({externalId:input.dependencyId});
      await request('POST',root+'/issueLink',{type:{name:'Blocks'},inwardIssue:{id:dependency.externalId},outwardIssue:{id:input.externalId}});
     }
    },
    addComment(input,{marker}){return request('POST',issue(input)+'/comment',{body:content(markerText(input.content,marker))});},
    async transitionWork(input){
     const result=await request('GET',issue(input)+'/transitions');
     const transition=result.transitions.find(t=>same(t.id,input.transitionId)&&same(t.to.id,input.status));
     if(!transition)reject('TRANSITION_UNAVAILABLE','The requested Jira transition is unavailable.');
     return request('POST',issue(input)+'/transitions',{transition:{id:String(transition.id)}});
    },
    async verify(operation,item,input){
     if(operation==='updateWork')return verifyFields(item,input.work,['title','content']);
     if(operation==='transitionWork')return same(item.status,input.status);
     const parent=!input.parentId||(cloud?same(item.parentId,input.parentId):same(item.epicKey,(await get({externalId:input.parentId})).key));
     return parent&&(!input.dependencyId||item.links.some(l=>l.type?.name==='Blocks'&&same(l.inwardIssue?.id,input.dependencyId)));
    }
   };
  }
 });
}
module.exports=[jira(true),jira(false)];

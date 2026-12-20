const http=require('node:http');
const https=require('node:https');
const {hash}=require('./planning-modes.cjs');

function trackerReader({endpoint=process.env.OPENPROJECT_URL,token}){
  if(!endpoint||!token)throw Error('Configure the read-only OpenProject adoption binding');
  const root=new URL(endpoint);
  if(!['localhost','127.0.0.1','[::1]','openproject','psimrace','host.docker.internal'].includes(root.hostname)||
    !['http:','https:'].includes(root.protocol)||root.username||root.password||root.pathname!=='/'||root.search||root.hash)
    throw Error('Adoption must use a bound local OpenProject endpoint');
  return async(projectId,offset)=>{
    const url=new URL('/api/v3/work_packages',root);
    url.searchParams.set('filters',JSON.stringify([{project:{operator:'=',values:[String(projectId)]}}]));
    url.searchParams.set('pageSize','100');
    url.searchParams.set('offset',String(offset));
    return new Promise((resolve,reject)=>{
      const client=root.protocol==='https:'?https:http;
      const request=client.get(url,{headers:{Accept:'application/hal+json',
        Authorization:'Basic '+Buffer.from('apikey:'+token).toString('base64')}},async response=>{
        try{
          if(response.statusCode!==200)throw Error('OpenProject inventory read failed with HTTP '+response.statusCode);
          const buffers=[];
          let length=0;
          for await(const chunk of response){
            length+=chunk.length;
            if(length>8*1024*1024)throw Error('OpenProject inventory page exceeds the read limit');
            buffers.push(chunk);
          }
          resolve(JSON.parse(Buffer.concat(buffers)));
        }catch(error){reject(error);}
      });
      request.on('error',reject);
    });
  };
}

const positive=value=>Number.isSafeInteger(value)&&value>0;
const linkId=(row,key)=>Number(row._links?.[key]?.href?.match(/\/(\d+)\/?$/)?.[1]);
async function inventory(read,projectId){
  const rows=new Map();
  let total;
  for(let offset=1;offset<=100;offset++){
    const page=await read(projectId,offset);
    const elements=page._embedded?.elements;
    if(!Array.isArray(elements)||!Number.isSafeInteger(page.total)||page.total<0||page.offset!==offset||
       (total!==undefined&&page.total!==total))throw Error('Incomplete OpenProject inventory');
    total=page.total;
    for(const row of elements){
      if(!positive(row.id)||rows.has(row.id)||linkId(row,'project')!==projectId||
         !Number.isSafeInteger(row.lockVersion)||row.lockVersion<0)
        throw Error('OpenProject inventory scope or revision changed');
      rows.set(row.id,row);
    }
    if(!page._links?.nextByOffset){
      if(rows.size!==total)throw Error('Incomplete OpenProject inventory');
      return [...rows.values()].sort((a,b)=>a.id-b.id);
    }
    if(!elements.length||rows.size>=total)throw Error('Inconsistent OpenProject pagination');
  }
  throw Error('OpenProject inventory exceeds the adoption preview limit');
}

async function previewAdoption(db,projectId,read){
  const types=await require('./project-types.cjs').binding(db,projectId);
  const {rows:[project]}=await db.query(`SELECT p.content,p.version,m.mode,m.epoch,m.tracker_project_id,m.tracker_instance
    FROM pm_workspace.features p LEFT JOIN pm_planning.project_modes m ON m.project_id=p.id WHERE p.id=$1`,[projectId]);
  if(!project)throw Error('Unknown project');
  const bound=Number(project.content.openProject?.id);
  const trackerProject=Number(project.tracker_project_id??bound);
  if(!positive(trackerProject)||(positive(bound)&&bound!==trackerProject))
    throw Error('Confirm a single OpenProject project binding before adoption');
  const {rows:known}=await db.query(`SELECT tracker_wp_id,id,epic_key AS key,NULL::bigint AS parent,$2::int AS type
    FROM pm_planning.epics WHERE project_id=$1 AND tracker_wp_id IS NOT NULL UNION ALL
    SELECT s.tracker_wp_id,s.id,s.story_key,e.tracker_wp_id,e.story_type_id::int
    FROM pm_planning.stories s JOIN pm_planning.epics e ON e.id=s.epic_id
    WHERE s.project_id=$1 AND s.tracker_wp_id IS NOT NULL`,[projectId,types.epic]);
  const rows=await require('./feature-tracker-scope.cjs').filterInventory(db,projectId,await inventory(read,trackerProject));
  const {rows:[current]}=await db.query(`SELECT p.version,m.mode,m.epoch,m.tracker_project_id,m.tracker_instance
    FROM pm_workspace.features p LEFT JOIN pm_planning.project_modes m ON m.project_id=p.id WHERE p.id=$1`,[projectId]);
  if(!current||['version','mode','epoch','tracker_project_id','tracker_instance'].some(key=>current[key]!==project[key]))throw Error('Workspace project changed during adoption preview');
  const receipts=Object.entries(project.content.items??{});
  const epicType=types.epic,storyType=types.story;
  const epics=new Set(rows.filter(row=>linkId(row,'type')===epicType).map(row=>row.id));
  const verified=[],ambiguous=[];
  const found=new Set();
  const prefix='[APM-'+projectId.slice(0,8)+'-';
  const seenMarkers=new Map();
  for(const [key] of receipts){
    const suffix=prefix+key+']';
    seenMarkers.set(key,rows.filter(row=>row.subject?.endsWith(suffix)).map(row=>row.id));
  }
  for(const row of rows){
    const type=linkId(row,'type');
    if(type!==epicType&&type!==storyType)continue;
    found.add(row.id);
    const parent=linkId(row,'parent')||null;
    const mapped=known.filter(item=>Number(item.tracker_wp_id)===row.id);
    const evidence=receipts.filter(([key,item])=>Number(item?.id)===row.id||
      row.subject?.endsWith(prefix+key+']'));
    const record={workPackageId:row.id,lockVersion:row.lockVersion,title:row.subject,
      statement:String(row.description?.raw??row.subject??'').trim().slice(0,4000),type:type===epicType?'epic':'story',
      parentWorkPackageId:parent,trackerIdentity:JSON.stringify([project.tracker_instance??'local-openproject',trackerProject,row.id])};
    if(type===storyType&&!epics.has(parent)){
      ambiguous.push({...record,reason:'missing_verified_epic_parent'});
    }else if(mapped.length>1||mapped.some(item=>item.type!==type||(Number(item.parent)||null)!==parent)||
       evidence.length>1||evidence.some(([key,item])=>Number(item?.type)!==type||(Number(item?.parent)||null)!==parent||
         (item?.id&&Number(item.id)!==row.id)||seenMarkers.get(key).length>1)){
      ambiguous.push({...record,reason:'conflicting_identity_evidence',legacyKeys:evidence.map(([key])=>key)});
    }else if(mapped.length||evidence.length){
      verified.push({...record,id:mapped[0]?.id??null,key:mapped[0]?.key??null,legacyKey:evidence[0]?.[0]??null,
        evidence:mapped.length?'existing_planning_identity':evidence[0][1].id?'legacy_receipt':'exact_legacy_marker',
        ...(type===storyType?{adoptedState:'created',locked:true}:{})});
    }else{
      ambiguous.push({...record,reason:'no_verified_workspace_mapping'});
    }
  }
  for(const [key,item] of receipts){
    if(positive(Number(item?.id))&&!found.has(Number(item.id)))
      ambiguous.push({workPackageId:Number(item.id),legacyKey:key,reason:'legacy_receipt_missing_or_wrong_type'});
  }
  const verifiedEpics=new Set(verified.filter(row=>row.type==='epic').map(row=>row.workPackageId));
  const adoptable=verified.filter(row=>{
    if(row.type==='epic'||verifiedEpics.has(row.parentWorkPackageId))return true;
    ambiguous.push({...row,reason:'unverified_workspace_epic'});
    return false;
  });
  const {rows:[lifecycle]}=await db.query("SELECT to_regclass('pm_planning.adoption_exclusions') IS NOT NULL AS installed");
  const excluded=lifecycle.installed?(await db.query(`SELECT tracker_wp_id AS "workPackageId",reason,transition_id AS "transitionId"
    FROM pm_planning.adoption_exclusions WHERE project_id=$1 AND tracker_project_id=$2 ORDER BY tracker_wp_id`,
  [projectId,trackerProject])).rows.map(row=>({...row,workPackageId:Number(row.workPackageId)})):[];
  const blocked=new Set(excluded.map(row=>row.workPackageId));
  const result={projectId,trackerProject,types,workspaceVersion:project.version,mode:project.mode??'legacy_backlog',
    epoch:project.epoch??'1',verified:adoptable.filter(row=>!blocked.has(row.workPackageId)),
    ambiguous:ambiguous.filter(row=>!blocked.has(row.workPackageId)),excluded};
  return {...result,previewHash:hash(result)};
}
module.exports={trackerReader,inventory,previewAdoption};

// Read current tracker state; historical completion receipts can outlive a reopen.
const snapshots=new Map();
async function coverage(projectId,content,storyIds,{tracker,now=Date.now}={}){
 const destination=Number(content.openProject?.id||content.settings?.openProjectId);
 if(!Number.isSafeInteger(destination)||destination<1)return null;
 const ids=[...storyIds].map(String).sort();
 if(!ids.length)return {count:0,percent:null};
 const key=projectId+':'+destination+':'+ids.join(',');
 const read=async()=>{
  try{
   const {client,collection}=require('./planning-v2/publication.cjs');
   const call=tracker||client({projectId:destination});
   const filters=[{status:{operator:'*',values:[]}},{id:{operator:'=',values:ids}}];
   const rows=await collection(call,'/api/v3/projects/'+destination+'/work_packages?pageSize=100&filters='+encodeURIComponent(JSON.stringify(filters)));
   const wanted=new Set(ids),statuses=new Map();
   for(const row of rows)if(wanted.has(String(row.id))){
    if(Number(row._links?.project?.href?.split('/').pop())!==destination)return null;
    const status=row._links?.status?.title;
    if(typeof status!=='string'||!status.trim())return null;
    statuses.set(String(row.id),status.trim());
   }
   if(statuses.size!==wanted.size)return null;
   const count=[...statuses.values()].filter(status=>/^groomed$/i.test(status)).length;
   return {count,percent:Math.round(count/wanted.size*100)};
  }catch{return null;}
 };
 if(tracker)return read();
 const saved=snapshots.get(key);
 if(saved&&saved.expires>now())return saved.promise;
 // Coalesce dashboard polling; never fall back to stale completion history.
 for(const [old,value] of snapshots)if(value.expires<=now())snapshots.delete(old);
 const promise=read();snapshots.set(key,{promise,expires:now()+10000});
 return promise;
}
module.exports={coverage};

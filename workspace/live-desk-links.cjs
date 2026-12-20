function publicRoot(kind,workspaceOrigin){
 const outline=kind==='outline_page';
 const configured=outline?process.env.OUTLINE_PUBLIC_URL:process.env.OPENPROJECT_PUBLIC_URL||process.env.OPENPROJECT_ADOPTION_URL;
 const fallback=outline?process.env.OUTLINE_URL:process.env.OPENPROJECT_URL;
 let url;try{url=new URL(configured||fallback);}catch{return null;}
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return null;
 if(['host.docker.internal','openproject','outline','localhost','127.0.0.1'].includes(url.hostname)&&workspaceOrigin){
  const workspace=new URL(workspaceOrigin);const host=workspace.hostname.endsWith('.ts.net')&&!outline?workspace.hostname.split('.')[0]:workspace.hostname;
  url=new URL('http://'+host+':'+(outline?'3000':'8080'));
 }
 return url;
}
async function resolve(pool,projectId,kind,id,{workspaceOrigin,artifactId,version}={}){
 if(kind==='outline_page'){
  if(!/^[a-f0-9-]{36}$/i.test(id)||!artifactId||!Number.isSafeInteger(version)||version<1)return null;
  if(!(await pool.query('SELECT 1 FROM pm_live.artifact_publications WHERE project_id=$1 AND id=$2 AND version=$3 AND outline_id=$4',[projectId,artifactId,version,id])).rowCount)return null;
  const root=publicRoot(kind,workspaceOrigin);return root?new URL('/doc/'+id,root).href:null;
 }
 if(!['epic','story','work_item'].includes(kind)||!/^\d+$/.test(id))return null;
 const column=kind==='epic'?'epic_id':kind==='story'?'story_id':'work_package_id';
 if(!(await pool.query(`SELECT 1 FROM pm_live.events WHERE project_id=$1 AND ${column}=$2 LIMIT 1`,[projectId,id])).rowCount)return null;
 const root=publicRoot(kind,workspaceOrigin);return root?new URL('/work_packages/'+id+'/activity',root).href:null;
}
module.exports={resolve,publicRoot};

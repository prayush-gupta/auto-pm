const {spawn}=require('node:child_process');
const {join}=require('node:path');
const {hash}=require('./planning-modes.cjs');
const services=require('./services.cjs');

const dimensions=768;
function config(){
  const batch=Number(process.env.AUTO_PM_EMBED_BATCH??32);
  const overlap=Number(process.env.AUTO_PM_EPIC_SIMILARITY_OVERLAP??0.70);
  const strong=Number(process.env.AUTO_PM_EPIC_SIMILARITY_STRONG??0.85);
  if(!Number.isInteger(batch)||batch<1||batch>256||!(overlap>=0&&overlap<strong&&strong<=1))
    throw Error('Invalid planning embedding batch size or similarity thresholds.');
  return {batch,overlap,strong};
}
const valid=vector=>Array.isArray(vector)&&vector.length===dimensions&&vector.every(Number.isFinite)&&
  Number.isFinite(Math.hypot(...vector))&&vector.some(component=>component!==0);

function cosine(vectors,pairs){
  if(!pairs.length)return Promise.resolve([]);
  if(vectors.some(vector=>!valid(vector)))throw Error('Incompatible planning embeddings.');
  return new Promise((resolve,reject)=>{
    const child=spawn('python3',[join(__dirname,'planning-cosine.py')]);
    let output='',error='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{output+=chunk;});
    child.stderr.setEncoding('utf8').on('data',chunk=>{error+=chunk;});
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.on('close',code=>{
      if(code!==0)return reject(Error('Planning cosine calculation failed. '+error.trim()));
      try{
        const values=JSON.parse(output);
        if(values.length!==pairs.length||!values.every(Number.isFinite))throw Error('Invalid cosine scores.');
        resolve(values);
      }catch(failure){reject(failure);}
    });
    child.stdin.end(JSON.stringify({vectors,pairs}));
  });
}

async function embeddingSession(db,projectId,{identity=services.modelIdentity,embed=services.embed}={}){
  const settings=config();
  let model;
  const retryable=cause=>Object.assign(Error('Planning embeddings unavailable. Retry the operation.',{cause}),
    {code:'PLANNING_EMBEDDING_RETRY'});
  return {
    ...settings,
    async vectors(texts){
      if(!texts.length)return [];
      try{model??=await identity();}
      catch(error){throw retryable(error);}
      if(!/^nomic-embed-text(?::[^@]+)?@\S+$/.test(model))
        throw Error('Planning requires the installed nomic-embed-text model and digest.');
      const keys=texts.map(hash);
      const unique=new Map(keys.map((key,index)=>[key,texts[index]]));
      const {rows}=await db.query(`SELECT content_hash,embedding FROM pm_planning.planning_embeddings
        WHERE project_id=$1 AND model_identity=$2 AND content_hash=ANY($3::text[])`,[projectId,model,[...unique.keys()]]);
      const found=new Map(rows.map(row=>[row.content_hash,row.embedding]));
      if([...found.values()].some(vector=>!valid(vector)))throw Error('Incompatible cached planning embedding.');
      const missing=[...unique].filter(([key])=>!found.has(key));
      for(let offset=0;offset<missing.length;offset+=settings.batch){
        const batch=missing.slice(offset,offset+settings.batch);
        let vectors;
        try{
          vectors=await embed(batch.map(([,text])=>text),{truncate:false,expectedIdentity:model});
          if(!Array.isArray(vectors)||vectors.length!==batch.length||vectors.some(vector=>!valid(vector)))
            throw Error('The embedding model returned an incompatible vector.');
        }catch(error){throw retryable(error);}
        const params=[projectId,model];
        const values=batch.map(([key],index)=>{
          params.push(key,vectors[index]);
          return '($1,$2,$'+(params.length-1)+',$'+params.length+'::double precision[])';
        });
        await db.query('INSERT INTO pm_planning.planning_embeddings(project_id,model_identity,content_hash,embedding) VALUES '
          +values.join(',')+' ON CONFLICT DO NOTHING',params);
        batch.forEach(([key],index)=>found.set(key,vectors[index]));
      }
      return keys.map(key=>found.get(key));
    },
    cosine,
  };
}

module.exports={embeddingSession,cosine,valid,config};

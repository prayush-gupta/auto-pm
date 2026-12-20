'use strict';
const defaults={mode:'standard',provider:'local',available:'local',minutes:30,searches:6,modelCalls:6,iterations:3,
 investigation:0,daily:0,monthly:0,managedReservation:0,managedPolicy:'disabled',preferred:'',excluded:'',fallback:'none',researchModel:'',synthesisModel:''};
const providers=['local',...require('./research-providers.cjs').bundle.adapters.map(a=>a.descriptor.id)];
function validate(input){
 const out={};
 for(const [key,fallback] of Object.entries(defaults)){
  const value=input[key]??fallback;
  if(typeof fallback==='number'){
   if(!Number.isSafeInteger(value)||value<0||value>100000000)throw Error('Invalid research limit');
  }else if(typeof value!=='string'||value.length>500)throw Error('Invalid research setting');
  out[key]=value;
 }
 if(!['disabled','bounded-account'].includes(out.managedPolicy)||!['standard','web','deep'].includes(out.mode)||!['none','offer-local'].includes(out.fallback)||
   out.available.split(',').some(v=>!providers.includes(v))||!out.available.split(',').includes(out.provider)||
   [out.preferred,out.excluded].some(v=>v&&!v.split(',').every(d=>/^[a-z0-9.-]+$/i.test(d)))||
   [out.researchModel,out.synthesisModel].some(m=>m&&(!/^[a-z0-9_.:/-]+$/i.test(m)||/cloud|openrouter/i.test(m)))||
   out.iterations>12||out.minutes>1440)throw Error('Invalid research policy');
 return out;
}
async function policy(db,scope){
 const rows=(await db.query('SELECT * FROM iam.research_policy WHERE scope IN ($1,$2)',['platform',scope.projectId])).rows;
 const platform=validate(rows.find(r=>r.scope==='platform')?.settings||{});
 const project=rows.find(r=>r.scope===scope.projectId)?.settings;
 const current=validate(project||platform);
 current.available=current.available.split(',').filter(v=>platform.available.split(',').includes(v)).join(',');
 for(const key of ['minutes','searches','modelCalls','iterations','investigation','daily','monthly'])
  current[key]=Math.min(platform[key],current[key]);
 current.managedReservation=platform.managedReservation;
 if(platform.managedPolicy==='disabled')current.managedPolicy='disabled';
 current.excluded=[...new Set([platform.excluded,current.excluded].filter(Boolean).join(',').split(','))].join(',');
 return {platform,current};
}
function ledger(pool,scopeFor){
 return async function research(featureId,authorize,action='read',body={}){
  const db=await pool.connect();
  try{
   const scope=await scopeFor(db,typeof featureId==='object'?featureId:{featureId});
   featureId=scope.featureId??null;
   if(!await authorize(action==='settings'?'configure':'read',scope,db))throw Error('Access denied');
   if(action==='platform'){
    if(!await authorize('configure',scope,db))throw Error('Access denied');
    return (await policy(db,scope)).platform;
   }
   if(action==='read'){
    const {current}=await policy(db,scope);
    return {...current,projectId:scope.projectId};
   }
   if(action==='lookup'){
    return (await db.query('SELECT outcome,result,actor IS NOT NULL AS background FROM iam.research_reservations WHERE feature_id IS NOT DISTINCT FROM $1 AND project_id=$2 AND investigation=$3 AND round=$4',
     [featureId,scope.projectId,body.id,body.index])).rows[0];
   }
   if(action==='cancel'){
    await db.query(`UPDATE iam.research_reservations SET cancellation=true,poll_after=CASE WHEN lease IS NULL THEN now() ELSE poll_after END
     WHERE project_id=$1 AND feature_id IS NOT DISTINCT FROM $2 AND investigation=$3 AND actor IS NOT NULL AND settled_at IS NULL AND outcome ? 'id'`,[scope.projectId,featureId,body.id]);
    return;
   }
   await db.query('BEGIN');
   await db.query("SELECT pg_advisory_xact_lock(hashtextextended('research-spend',0))");
   const {platform,current}=await policy(db,scope);
   let result;
   if(action==='settings'){
    await db.query('INSERT INTO iam.research_policy VALUES($1,$2) ON CONFLICT(scope) DO UPDATE SET settings=excluded.settings',
     [body.platform===true?'platform':scope.projectId,validate(body.settings)]);
   }else if(action==='reserve'){
    const {id,index,provider}=body;
    if(!Number.isSafeInteger(index)||index<0||!providers.includes(provider))throw Error('Invalid reservation');
    const mills=provider==='research.tavily'?8:provider==='research.gemini'?current.managedReservation:0;
    if(!current.minutes||body.started&&Date.now()-body.started>=current.minutes*60000||
       !current.available.split(',').includes(provider)||provider==='research.gemini'&&(!mills||current.managedPolicy!=='bounded-account')||
      index>=current.iterations||index+Number(Boolean(body.contextCall))>=current.modelCalls|| (index+1)*(provider==='local'?2:1)>current.searches||
      body.estimate!==undefined&&mills>body.estimate||provider==='research.gemini'&&current.excluded)throw Error('Research provider or limit unavailable');
    const {rows:[usage]}=await db.query(`SELECT
      coalesce(sum(reserved_mills) FILTER(WHERE investigation=$1),0) AS job,
      coalesce(sum(reserved_mills) FILTER(WHERE created_at>=date_trunc('day',now(),'UTC')),0) AS day,
      coalesce(sum(reserved_mills) FILTER(WHERE created_at>=date_trunc('month',now(),'UTC')),0) AS month,
      coalesce(sum(reserved_mills) FILTER(WHERE project_id=$2 AND created_at>=date_trunc('day',now(),'UTC')),0) AS project_day,
      coalesce(sum(reserved_mills) FILTER(WHERE project_id=$2 AND created_at>=date_trunc('month',now(),'UTC')),0) AS project_month
      FROM iam.research_reservations WHERE investigation=$1 OR created_at>=date_trunc('month',now(),'UTC')`,[id,scope.projectId]);
    if(+usage.job+mills>current.investigation||+usage.day+mills>platform.daily||+usage.month+mills>platform.monthly||
       +usage.project_day+mills>current.daily||+usage.project_month+mills>current.monthly)throw Error('Research spending limit reached');
    const stored=await db.query('INSERT INTO iam.research_reservations(feature_id,project_id,investigation,round,provider,reserved_mills) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
     [featureId,scope.projectId,id,index,provider,mills]);
    if(!stored.rowCount)throw Error('Round already reserved. Reconcile the interrupted reservation.');
    const identity=require('./iam/context.cjs').storage.getStore()?.context;
    if(provider==='research.gemini'&&identity?.sessionId&&process.env.IAM_AUTHENTICATION==='native'){
     await db.query(`UPDATE iam.research_reservations SET actor=$3,connection_id=$4,contextual=$5,started_at=to_timestamp($6/1000.0)
      WHERE project_id=$1 AND investigation=$2 AND round=0`,[scope.projectId,id,identity.actorId,body.connectionId,body.contextual===true,body.started]);
    }
    result=mills;
   }else if(action==='receipt'){
    await db.query(`UPDATE iam.research_reservations SET outcome=$4,
     result=CASE WHEN actor IS NOT NULL THEN $6::jsonb END,
     poll_after=CASE WHEN actor IS NOT NULL AND $4::jsonb->>'status'='pending' AND $4::jsonb ? 'id' THEN now()+interval '5 seconds' END,
     settled_at=CASE WHEN $4::jsonb->>'status' IN ('complete','failed','cancelled') THEN now() END
     WHERE feature_id IS NOT DISTINCT FROM $1 AND investigation=$2 AND round=$3 AND project_id=$5`,
     [featureId,body.id,body.index,body.outcome,scope.projectId,body.result||null]);
   }else throw Error('Invalid ledger action');
   await db.query('COMMIT');
   return result;
  }catch(e){await db.query('ROLLBACK');throw e;}
  finally{db.release();}
 };
}
module.exports={ledger,validate,defaults,policy};

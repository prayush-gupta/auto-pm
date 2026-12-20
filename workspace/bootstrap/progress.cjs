'use strict';
// Persist real checkpoints alongside the attempt; no separate polling or job state.
async function report(pool,project,attempt,phase,message,counts={}){
 const update={phase,message,counts,at:new Date().toISOString()};
 await require('./ownership-context.cjs').query(pool,`UPDATE pm_planning.bootstrap_attempts a
 SET progress=jsonb_set(a.progress,'{discovery}',$2::jsonb||jsonb_build_object('history',(
  SELECT jsonb_agg(value ORDER BY ordinal) FROM (
   SELECT value,ordinal FROM jsonb_array_elements(coalesce(a.progress->'discovery'->'history','[]'::jsonb)||jsonb_build_array($2::jsonb))
   WITH ORDINALITY e(value,ordinal) ORDER BY ordinal DESC LIMIT 80
  ) recent)))
 WHERE a.id=$1 AND a.stage='discovery' AND a.status='running'
 AND EXISTS(SELECT 1 FROM pm_planning.bootstrap_runs r WHERE r.id=a.run_id AND r.project_id=$3)`,[attempt.id,JSON.stringify(update),project.id]);
}
module.exports={report};

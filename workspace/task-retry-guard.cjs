'use strict';
// Called under the desk command advisory lock, before accepting a continuation.
async function check(db,projectId,actionId){
 const busy=await db.query(`SELECT 1 FROM pm_live.actions target
 JOIN pm_live.activities task ON task.project_id=target.project_id AND task.activity_id=target.activity_id
 JOIN pm_live.activities other ON other.project_id=task.project_id AND
  (other.activity_id=task.activity_id OR task.work_package_id IS NOT NULL AND other.work_package_id=task.work_package_id
   OR task.story_id IS NOT NULL AND other.story_id=task.story_id)
 WHERE target.project_id=$1 AND target.id=$2 AND
 (other.status IN ('queued','running') OR EXISTS (
  SELECT 1 FROM pm_live.actions a JOIN pm_live.commands c ON c.project_id=a.project_id AND c.action_id=a.id
  WHERE a.project_id=other.project_id AND a.activity_id=other.activity_id AND c.status IN ('submitted','applying')
 )) LIMIT 1`,[projectId,actionId]);
 if(busy.rows.length)throw Error('Work is already queued or running. Refresh to follow the current execution.');
}
module.exports={check};

BEGIN;
-- Legacy SECURITY DEFINER state machines remain unavailable to IAM runtime.
-- Scoped gateway writes retain immutable history and exact resource/actor fences.
CREATE POLICY iam_idea_insert_resource ON journey.ideas AS RESTRICTIVE FOR INSERT TO iam_application,iam_worker
 WITH CHECK(id::text=current_setting('iam.resource_id',true) AND current_setting('iam.resource_kind',true)='journey.idea');
CREATE POLICY iam_idea_update_resource ON journey.ideas AS RESTRICTIVE FOR UPDATE TO iam_application,iam_worker
 USING(id::text=current_setting('iam.resource_id',true) AND current_setting('iam.resource_kind',true)='journey.idea')
 WITH CHECK(id::text=current_setting('iam.resource_id',true) AND current_setting('iam.resource_kind',true)='journey.idea');
CREATE POLICY iam_idea_delete_resource ON journey.ideas AS RESTRICTIVE FOR DELETE TO iam_application,iam_worker USING(false);
CREATE POLICY iam_outline_receipt_identity ON journey.processed_events AS RESTRICTIVE FOR INSERT TO iam_application,iam_worker
 WITH CHECK(actor::text=current_setting('iam.actor_id',true) AND idea_id::text=current_setting('iam.resource_id',true)
 AND current_setting('iam.resource_kind',true)='journey.idea' AND
 ((step IN ('create','save') AND current_setting('iam.operation',true)='requirements.edit') OR
 (step='submit' AND current_setting('iam.operation',true)='approval.submit')));
COMMIT;

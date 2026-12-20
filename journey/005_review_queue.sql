BEGIN;
CREATE VIEW journey.review_queue AS
SELECT i.project_id,'A'::text AS gate,i.id AS entity_id,i.version,i.draft AS content
 FROM journey.ideas i WHERE i.state='outline_pending_approval'
UNION ALL
SELECT s.project_id,'B',s.idea_id,s.version,s.proposal FROM journey.structure_versions s
 WHERE NOT EXISTS (SELECT 1 FROM journey.structure_versions newer WHERE newer.project_id=s.project_id AND newer.idea_id=s.idea_id AND newer.version>s.version)
 AND NOT EXISTS (SELECT 1 FROM journey.structure_decisions d WHERE d.project_id=s.project_id AND d.idea_id=s.idea_id AND d.step='approve')
UNION ALL
SELECT t.project_id,'C',t.id,t.revision,t.draft FROM journey.stories t WHERE t.state='pending_story_approval' OR (t.state='changes_requested' AND t.attention);
CREATE FUNCTION journey.pending_reviews(p bigint) RETURNS SETOF journey.review_queue
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,journey AS $$
 SELECT q.* FROM journey.review_queue q WHERE q.project_id=p AND EXISTS (
 SELECT 1 FROM journey.project_actors a WHERE a.project_id=p AND a.login=session_user AND a.actor_type='human')
 ORDER BY q.gate,q.entity_id
$$;
REVOKE ALL ON FUNCTION journey.pending_reviews(bigint) FROM PUBLIC;
COMMIT;

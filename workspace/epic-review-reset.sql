BEGIN;
GRANT DELETE ON pm_planning.doc_epic_map,pm_planning.event_outbox,
  pm_planning.write_intents,pm_planning.epics TO autopm_p3_reviewer;
COMMIT;

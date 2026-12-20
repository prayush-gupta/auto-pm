BEGIN;
ALTER TABLE pm_planning.diagram_registry DROP CONSTRAINT diagram_registry_diagram_type_check;
ALTER TABLE pm_planning.diagram_registry ADD CONSTRAINT diagram_registry_diagram_type_check
  CHECK (diagram_type IN ('flowchart','sequenceDiagram','stateDiagram-v2','erDiagram','gantt'));
ALTER TABLE pm_planning.diagram_registry DROP CONSTRAINT diagram_registry_status_check;
ALTER TABLE pm_planning.diagram_registry ADD CONSTRAINT diagram_registry_status_check
  CHECK (status IN ('proposed','approved','published','stale','conflict','orphaned','locked','failed','superseded'));
COMMIT;

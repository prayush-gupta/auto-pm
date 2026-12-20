BEGIN;
CREATE TABLE IF NOT EXISTS pm_live.artifact_publications(
 project_id uuid NOT NULL,id text NOT NULL,version integer NOT NULL,outline_id uuid NOT NULL,
 label text NOT NULL,outline_revision integer,confirmed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(project_id,id,version,outline_id),FOREIGN KEY(project_id,id,version) REFERENCES pm_live.artifacts(project_id,id,version)
);
GRANT SELECT,INSERT ON pm_live.artifact_publications TO autopm_p3_reviewer,autopm_p3_agent;
COMMIT;

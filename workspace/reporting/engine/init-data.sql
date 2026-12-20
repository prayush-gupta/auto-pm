CREATE TABLE IF NOT EXISTS work_items (
 id bigint PRIMARY KEY, parent bigint, subject text NOT NULL, type text, status text,
 closed boolean, eligible boolean, effort double precision, start_date date, end_date date,
 milestone boolean, assignee text, tracker_percentage double precision, risk text
);
CREATE TABLE IF NOT EXISTS refresh_state(refreshed_at timestamptz, generation bigint NOT NULL DEFAULT 0);
INSERT INTO refresh_state SELECT NULL,0 WHERE NOT EXISTS(SELECT 1 FROM refresh_state);
-- Separate credential created by init.sh; cannot read Superset metadata or write data.

ALTER TABLE work_items ADD COLUMN IF NOT EXISTS gantt_end date;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS hierarchy_label text;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS undated boolean;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS dependencies text;

ALTER TABLE work_items ADD COLUMN IF NOT EXISTS epic_id bigint;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS epic text;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS story_id bigint;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS story text;
ALTER TABLE work_items ADD COLUMN IF NOT EXISTS root_id bigint;

CREATE TABLE IF NOT EXISTS integration_activity (
 source text NOT NULL, record_type text NOT NULL, reference text NOT NULL,
 label text, state text, recorded_at timestamptz, quantity numeric NOT NULL DEFAULT 1
);

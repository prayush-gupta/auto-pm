#!/bin/sh
set -eu
. /installation/runtime.env
psql_init() { psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" "$@"; }
psql_init -v reviewer="$REVIEWER_PASSWORD" -v agent="$AGENT_PASSWORD" <<'SQL'
CREATE ROLE autopm_p3_reviewer LOGIN PASSWORD :'reviewer';
CREATE ROLE autopm_p3_agent LOGIN PASSWORD :'agent';
SQL
cd /release
for migration in journey/00[1-6]_*.sql; do
    psql_init -q -f "$migration"
done
cd workspace
for migration in \
    schema model-broker model-results model-parallelism model-checkpoints closed-models \
    planning-slice planning-modes planning-lifecycle planning-content planning-effects requirement-registry \
    epic-registry epic-structure epic-semantic epic-cleanup epic-completion epic-planning-checkpoints epic-incremental \
    diagram-registry diagram-gantt blockers execution-controls trace-schema \
    live-desk shared-grooming-destinations live-desk-envelope live-desk-commands live-desk-native \
    live-desk-publications live-desk-webhook live-desk-openproject live-desk-tracker-history live-desk-workspace \
    live-desk-hierarchy planning-v2/schema bootstrap/schema project-prompts/schema context-pipeline/schema; do
    psql_init -q -f "$migration.sql"
done
for migration in iam/0*.sql; do
    psql_init -q -f "$migration"
done
for migration in reporting/001-reporting.sql reporting/002-operations.sql reporting/003-retention-publication.sql; do
    psql_init -q -f "$migration"
done
psql_init -v app="$APPS_DB_PASSWORD" -v worker="$WORKER_DB_PASSWORD" -v control="$CONTROL_DB_PASSWORD" <<'SQL'
CREATE ROLE autopm_application LOGIN PASSWORD :'app';
CREATE ROLE autopm_worker LOGIN PASSWORD :'worker';
CREATE ROLE autopm_control LOGIN PASSWORD :'control';
GRANT iam_application TO autopm_application;
GRANT iam_worker TO autopm_worker;
GRANT iam_provisioner TO autopm_control;
UPDATE iam.control_state SET maintenance=false WHERE id=1;
SQL

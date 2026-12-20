#!/bin/sh
set -eu
umask 077
rm -f /installation/.database-ready /installer/.database-ready
if [ "${PG_MAJOR:-}" != 16 ] || { [ -f "$PGDATA/PG_VERSION" ] && [ "$(cat "$PGDATA/PG_VERSION")" != "$PG_MAJOR" ]; }; then
    echo 'Expected a PostgreSQL 16 image and a compatible data directory.' >&2
    exit 1
fi
random_secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
admin_file="$(dirname "$PGDATA")/.autopm-admin-password"
if [ ! -s "$admin_file" ]; then
    if [ -s "$PGDATA/PG_VERSION" ]; then
        echo 'Installation database credential is missing.' >&2
        exit 1
    fi
    random_secret > "$admin_file.new"
    mv "$admin_file.new" "$admin_file"
fi
export POSTGRES_PASSWORD
POSTGRES_PASSWORD="$(cat "$admin_file")"
if [ ! -s /installation/runtime.env ] || [ ! -s /installer/installer.env ]; then
    if [ -s "$PGDATA/PG_VERSION" ]; then
        echo 'Installation credential volume is missing. Restore it with the database volume.' >&2
        exit 1
    fi
    random_secret > /installation/api-keys-master-key
    chmod 444 /installation/api-keys-master-key
    installer_key="$(random_secret)"
    runner_token="$(random_secret)"
    rag_key="$(random_secret)"
    {
        printf 'INSTALLER_KEY=%s\nAUTO_PM_TOKEN=%s\nAUTO_PM_RAG_KEY=%s\n' "$installer_key" "$runner_token" "$rag_key"
        for name in REVIEWER_PASSWORD AGENT_PASSWORD WORKSPACE_BRIDGE_KEY APPS_DB_PASSWORD WORKER_DB_PASSWORD CONTROL_DB_PASSWORD; do
            printf '%s=%s\n' "$name" "$(random_secret)"
        done
    } > /installation/runtime.env.new
    chmod 444 /installation/runtime.env.new
    {
        printf 'INSTALLER_KEY=%s\nAUTO_PM_RAG_KEY=%s\n' "$installer_key" "$rag_key"
        printf 'OPENPROJECT_ADMIN_PASSWORD=%s\n' "aA8!$(random_secret)"
        for name in OUTLINE_DB_PASSWORD OUTLINE_SECRET_KEY OUTLINE_UTILS_SECRET OPENPROJECT_SECRET N8N_ENCRYPTION_KEY DEX_CLIENT_SECRET DEX_PASSWORD DEGOOG_SETTINGS_PASSWORDS; do
            printf '%s=%s\n' "$name" "$(random_secret)"
        done
    } > /installer/installer.env.new
    chmod 400 /installer/installer.env.new
    mv /installer/installer.env.new /installer/installer.env
    mv /installation/runtime.env.new /installation/runtime.env
fi
for name in DEX_CLIENT_SECRET DEX_PASSWORD DEGOOG_SETTINGS_PASSWORDS; do
    if ! grep -q "^$name=" /installer/installer.env; then
        printf '%s=%s\n' "$name" "$(random_secret)" >> /installer/installer.env
    fi
done
chown postgres:root /installer /installer/installer.env
chmod 440 /installer/installer.env
chown postgres:postgres /outline-auth
# Keep upstream initialization; apply the additive onboarding migration on
# restarts too. Health stays false until the durable schema/configuration agrees.
rm -f "$PGDATA/.autopm-initialized"
docker-entrypoint.sh "$@" &
database_pid=$!
trap 'kill -TERM "$database_pid" 2>/dev/null || true' TERM INT
export PGPASSWORD="$POSTGRES_PASSWORD"
psql_runtime() { psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d "$POSTGRES_DB" "$@"; }
until psql_runtime -Atqc 'SELECT 1' >/dev/null 2>&1; do
    kill -0 "$database_pid" 2>/dev/null || { wait "$database_pid"; exit 1; }
    sleep 1
done
psql_runtime -q -f /release/workspace/iam/041-managed-tool-credentials.sql
psql_runtime -q -f /release/workspace/iam/051-project-source-ownership.sql
# Fresh installation runs all numbered migrations. Resume upgrades only at a
# committed boundary, including when the previous start was interrupted.
if [ "$(psql_runtime -Atqc "SELECT to_regclass('pm_workspace.tracker_package_owners') IS NULL")" = t ]; then
    psql_runtime -q -f /release/workspace/iam/065-hybrid-openproject-bindings.sql
fi
if [ "$(psql_runtime -Atqc "SELECT to_regclass('pm_live.grooming_packages') IS NULL")" = t ]; then
    psql_runtime -q -f /release/workspace/iam/066-feature-grooming.sql
fi
if [ "$(psql_runtime -Atqc "SELECT to_regprocedure('iam.runner_package_owned(uuid,bigint,bigint)') IS NULL")" = t ]; then
    psql_runtime -q -f /release/workspace/iam/067-runner-tracker-ownership.sql
fi
if [ "$(psql_runtime -Atqc "SELECT to_regclass('pm_workspace.project_foundations') IS NULL")" = t ]; then
    psql_runtime -q -f /release/workspace/iam/068-project-foundation.sql
fi
if [ "$(psql_runtime -Atqc "SELECT count(*) FROM information_schema.columns WHERE table_schema IN ('iam','pm_workspace') AND table_name='sessions' AND column_name='cleanup_archived_at'")" != 2 ] ||
   [ "$(psql_runtime -Atqc "SELECT to_regclass('pm_workspace.session_cleanup_receipts') IS NOT NULL")" != t ] ||
   [ "$(psql_runtime -Atqc "SELECT relrowsecurity AND relforcerowsecurity AND
       CASE WHEN to_regrole('autopm_p3_reviewer') IS NULL THEN true ELSE
         has_column_privilege('autopm_p3_reviewer','pm_workspace.sessions','cleanup_archived_at','UPDATE')
         AND EXISTS (SELECT FROM pg_policy WHERE polrelid=c.oid AND polname='legacy_cleanup_insert')
         AND (SELECT bool_and(has_column_privilege('autopm_p3_reviewer',c.oid,col,'INSERT'))
              FROM unnest(ARRAY['operation_id','actor','action','affected']) AS fields(col))
       END FROM pg_class c WHERE c.oid='pm_workspace.session_cleanup_receipts'::regclass")" != t ]; then
    psql_runtime -q -f /release/workspace/iam/069-session-archive.sql
fi
# 070 owns a single transaction. Reject foreign historical receipts before
# backfill and refuse readiness if a partial installation lacks its guards.
claims=$(psql_runtime -Atqc "SELECT to_regclass('pm_workspace.foundation_package_claims') IS NULL")
if [ "$claims" = t ]; then
    foreign=$(psql_runtime -Atqc "SELECT EXISTS (
        SELECT 1 FROM pm_workspace.project_foundations f
        CROSS JOIN LATERAL jsonb_array_elements(f.state->'work') w
        WHERE w->'publication'->>'trackerId' IS NOT NULL
          AND w->>'projectId' IS DISTINCT FROM f.project_id::text)")
    [ "$foreign" = f ] || { echo 'Review foreign Foundation receipts before migration.' >&2; exit 1; }
    psql_runtime -q -f /release/workspace/iam/070-project-foundation-execution.sql
fi
guards=$(psql_runtime -Atqc "SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('O','A') AND
    (tgrelid,tgname) IN (
      ('pm_workspace.project_repositories'::regclass,'foundation_repository_registration'),
      ('pm_workspace.tracker_package_owners'::regclass,'foundation_feature_receipt'),
      ('pm_workspace.project_foundations'::regclass,'foundation_project_receipt'))")
[ "$guards" = 3 ] || { echo 'Incomplete Foundation execution migration.' >&2; exit 1; }
if [ "$(psql_runtime -Atqc "SELECT count(*) FROM pg_policies WHERE schemaname='pm_live' AND tablename='artifact_approvals' AND policyname='iam_design_approval'")" = 0 ]; then
    psql_runtime -q -f /release/workspace/iam/071-design-approval.sql
fi
if [ "$(psql_runtime -Atqc "SELECT count(*) FROM pg_policies WHERE schemaname='pm_workspace' AND tablename='project_api_keys' AND policyname='parent_key_read'")" = 0 ]; then
    psql_runtime -q -f /release/workspace/iam/072-parent-model-keys.sql
fi
if [ "$(psql_runtime -Atqc "SELECT count(*) FROM pg_constraint WHERE conrelid='pm_workspace.project_api_keys'::regclass AND conname='legacy_aad_requires_parent'")" = 0 ]; then
    psql_runtime -q -f /release/workspace/iam/073-migrate-feature-credentials.sql
fi
if [ "$(psql_runtime -Atqc "SELECT count(*) FROM information_schema.columns WHERE table_schema='pm_workspace' AND table_name='projects' AND column_name='reporting_idle_days'")" = 0 ]; then
    psql_runtime -q -f /release/workspace/iam/074-reporting-settings.sql
fi
if [ ! -s /installation/api-keys-master-key ]; then
    count=$(psql_runtime -Atqc 'SELECT count(*) FROM pm_workspace.project_api_keys WHERE sealed IS NOT NULL')
    [ "$count" = 0 ] || { echo 'Restore the existing API key encryption key with the database.' >&2; kill -TERM "$database_pid"; exit 1; }
    random_secret > /installation/api-keys-master-key
    chmod 444 /installation/api-keys-master-key
fi
if [ ! -s /outline-auth/dex.json ]; then
    . /installer/installer.env
    hash=$(psql_runtime -At -v password="$DEX_PASSWORD" <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgcrypto;
SELECT crypt(:'password',gen_salt('bf',12));
SQL
)
    hash=$(printf '%s\n' "$hash" | tail -1)
    printf '{"issuer":"http://127.0.0.1:18784","storage":{"type":"sqlite3","config":{"file":"/data/dex.db"}},"web":{"http":"0.0.0.0:5556"},"oauth2":{"skipApprovalScreen":true},"enablePasswordDB":true,"staticClients":[{"id":"outline","secret":"%s","redirectURIs":["http://127.0.0.1:18782/auth/oidc.callback"],"name":"Outline"}],"staticPasswords":[{"email":"operator@autopm.local","username":"operator","userID":"local-outline-owner","hash":"%s"}]}' "$DEX_CLIENT_SECRET" "$hash" > /outline-auth/dex.json.new
    chmod 444 /outline-auth/dex.json.new
    mv /outline-auth/dex.json.new /outline-auth/dex.json
fi
gosu postgres touch "$PGDATA/.autopm-initialized"
touch /installation/.database-ready /installer/.database-ready
wait "$database_pid"



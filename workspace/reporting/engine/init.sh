#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -f /init/init-data.sql
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=reader_password="$REPORTING_READER_PASSWORD" <<'SQL'
CREATE ROLE report_reader LOGIN PASSWORD :'reader_password';
GRANT CONNECT ON DATABASE reporting TO report_reader;
GRANT USAGE ON SCHEMA public TO report_reader;
GRANT SELECT ON work_items,refresh_state TO report_reader;
ALTER ROLE report_reader SET default_transaction_read_only=on;
ALTER ROLE report_reader SET statement_timeout='30s';
SQL

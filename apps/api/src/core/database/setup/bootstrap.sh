#!/usr/bin/env bash
# Creates Kiseki's two database roles and locks down the database (decision 021).
# Run once per environment with admin rights; safe to run again (it only fixes what's missing or wrong).
#
#   Locally: the Postgres image runs it on first start (compose.yaml mounts it into /docker-entrypoint-initdb.d).
#   Elsewhere: KISEKI_ADMIN_URL=postgres://<admin>@<host>/kiseki KISEKI_OWNER_PASSWORD=… KISEKI_APP_PASSWORD=… ./bootstrap.sh
#   It sets up the database it connects to (the URL's database, or POSTGRES_DB in the container).
#
# Roles:
#   kiseki_owner  owns the database, so it can create tables (Postgres 15+ lets only the owner create in "public").
#                 Runs migrations. Never given to the API.
#   kiseki_app    the API's role: may connect and use the schema; each table's own grants decide the rest.
set -euo pipefail

: "${KISEKI_OWNER_PASSWORD:?must be set}"
: "${KISEKI_APP_PASSWORD:?must be set}"
# Where database-access.sql is: next to this script, unless the container mounts it elsewhere.
database_dir="${KISEKI_DATABASE_DIR:-$(dirname "$0")}"

psql_args=(--no-psqlrc --set=ON_ERROR_STOP=1 --quiet)
if [[ -n "${KISEKI_ADMIN_URL:-}" ]]; then
   psql_args+=("$KISEKI_ADMIN_URL")
else
   # Inside the Postgres container during first start: the image's admin user, over the local socket.
   psql_args+=(--username="${POSTGRES_USER:-postgres}" --dbname="${POSTGRES_DB:-kiseki}")
fi

# 1. The roles. They belong to the whole Postgres server, not to one database.
# Passwords travel as psql variables, so psql quotes them safely (:'name') and they never appear in the SQL text.
psql "${psql_args[@]}" \
   --set=owner_password="$KISEKI_OWNER_PASSWORD" \
   --set=app_password="$KISEKI_APP_PASSWORD" <<'SQL'
-- Postgres has no CREATE ROLE IF NOT EXISTS: build the statement only when the role is missing, then run it (\gexec).
-- New roles start with no special powers (not superuser, can't bypass row-level security, can't create roles or
-- databases). We don't repeat those words here: on hosted Postgres only a superuser may write them, even as "NO…".
SELECT 'CREATE ROLE kiseki_owner LOGIN'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kiseki_owner') \gexec
SELECT 'CREATE ROLE kiseki_app LOGIN NOINHERIT'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kiseki_app') \gexec

ALTER ROLE kiseki_owner WITH LOGIN PASSWORD :'owner_password';
-- NOINHERIT: kiseki_app never picks up rights from another role, even if someone adds it to one by mistake.
ALTER ROLE kiseki_app WITH LOGIN NOINHERIT PASSWORD :'app_password';

-- Backstops for the API's sessions, set on the role so they also hold through a connection pooler.
-- They end a bug's runaway query or forgotten open transaction before it blocks everyone else.
-- Migrations run as kiseki_owner and aren't limited (data changes can take a while).
ALTER ROLE kiseki_app SET statement_timeout = '15s';
ALTER ROLE kiseki_app SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE kiseki_app SET transaction_timeout = '60s';
-- Fixed, so a name always means the same table, and times always read in UTC.
ALTER ROLE kiseki_app SET search_path = public;
ALTER ROLE kiseki_app SET timezone = 'UTC';
ALTER ROLE kiseki_owner SET search_path = public;
ALTER ROLE kiseki_owner SET timezone = 'UTC';

-- Fail loudly if either role has powers that would get around row-level security.
DO $$
BEGIN
   IF EXISTS (
      SELECT FROM pg_roles
      WHERE rolname IN ('kiseki_owner', 'kiseki_app')
        AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)
   ) THEN
      RAISE EXCEPTION 'kiseki_owner and kiseki_app must not be superusers, bypass row-level security, or create roles or databases';
   END IF;
   IF EXISTS (
      SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'kiseki_app'
   ) THEN
      RAISE EXCEPTION 'kiseki_app must not belong to any other role';
   END IF;
END
$$;
SQL

# 2. The database's own access rules, shared with the test setup so both always match.
psql "${psql_args[@]}" --file="$database_dir/database-access.sql"

echo "Kiseki database roles and access rules are ready."

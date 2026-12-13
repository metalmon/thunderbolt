#!/usr/bin/env bash
# Create the role and database Keycloak logs in as, on a Postgres that is ALREADY
# initialised.
#
# conf/postgres/init-db/ runs on the FIRST initialisation of an empty data
# directory and never again. A stand that has been running — in particular one
# being moved from the embedded H2 to production mode — therefore never executes
# 02-keycloak.sh: the role and the database are missing, and Keycloak stops at
# "FATAL: database \"keycloak\" does not exist" before it ever reaches the realm.
#
# Safe to run on a stand that is already correct: the role has its password
# aligned with .env, the database is created only if absent. Nothing is dropped.
#
# Usage: scripts/ensure-keycloak-db.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

[[ -f .env ]] || { echo "No .env found — run scripts/gen-secrets.sh <host> first." >&2; exit 1; }
password="$(sed -n 's/^KEYCLOAK_DB_PASSWORD=//p' .env | head -1)"
[[ -n "$password" ]] || { echo "KEYCLOAK_DB_PASSWORD is empty in .env — nothing to set." >&2; exit 1; }

docker compose ps --status running --services 2>/dev/null | grep -qx postgres || {
  echo "Postgres is not running — start it first: docker compose up -d postgres" >&2
  exit 1
}

# The password reaches psql as a variable, never as SQL text: interpolating it would
# be an injection waiting for the first password with a quote in it.
#
# SQL goes in on STDIN rather than through `-c`: psql substitutes `:'name'` only in
# input it reads, never in a `-c` command, where the token reaches the server verbatim
# and fails with "syntax error at or near :". conf/postgres/init-db/01-powersync.sh
# feeds it the same way, which is why that one works.
in_db() { docker compose exec -T postgres psql -tAU postgres -d postgres "$@" | tr -d ''; }
as_postgres() {
  docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -v role_password="$password"     -U postgres -d postgres >/dev/null
}

if [[ "$(in_db -c "select 1 from pg_roles where rolname='keycloak'")" == "1" ]]; then
  as_postgres <<'SQL'
ALTER ROLE keycloak WITH LOGIN PASSWORD :'role_password';
SQL
  echo "role keycloak: password aligned with .env"
else
  as_postgres <<'SQL'
CREATE ROLE keycloak WITH LOGIN PASSWORD :'role_password';
SQL
  echo "role keycloak: created"
fi

# CREATE DATABASE cannot run inside a transaction, so it is guarded from the shell
# rather than from a DO block. No variable in it, so `-c` is fine here.
if [[ "$(in_db -c "select 1 from pg_database where datname='keycloak'")" == "1" ]]; then
  echo "database keycloak: already there"
else
  docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d postgres     -c 'CREATE DATABASE keycloak OWNER keycloak' >/dev/null
  echo "database keycloak: created"
fi

echo "Now start Keycloak: docker compose up -d keycloak"

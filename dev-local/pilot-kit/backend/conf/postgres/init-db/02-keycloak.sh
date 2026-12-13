#!/bin/sh
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# Postgres setup for Keycloak in production mode. Runs on FIRST init only — the
# official entrypoint skips this directory entirely once ./data/postgres holds a
# database.
#
# Keycloak owns its schema: it creates and migrates its own tables on first start,
# so all that is needed here is a login role and an empty database owned by it.
# Its own database rather than a schema in `postgres`: Keycloak's tables are not
# the application's, nothing may join across them, and a pg_dump of the account
# list should not carry the pilot's chats with it.
set -eu

: "${KEYCLOAK_DB_PASSWORD:?set it in .env — scripts/gen-secrets.sh generates it}"

# -v plus :'role_password' so psql quotes and escapes the value itself; interpolating it
# into the SQL text would be an injection waiting for the first password with a quote.
psql -v ON_ERROR_STOP=1 -v role_password="$KEYCLOAK_DB_PASSWORD" \
  --username "$POSTGRES_USER" --dbname postgres <<'SQL'
CREATE ROLE keycloak WITH LOGIN PASSWORD :'role_password';
CREATE DATABASE keycloak OWNER keycloak;
SQL

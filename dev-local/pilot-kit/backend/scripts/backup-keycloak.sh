#!/usr/bin/env bash
# Copy of Keycloak's database — the pilot's whole account list.
#
# Keycloak runs in production mode on the kit's own Postgres, so this is a pg_dump
# of the `keycloak` database and the stand stays up while it runs. (It used to be a
# cold tar of an embedded H2 file, which meant stopping the IdP for every backup.)
#
# A dump rather than a realm export: the export the admin console and the admin API
# produce leaves credentials out, so a login cannot be restored from it, and even the
# offline `kc.sh export`, which does carry them, needs the server stopped and covers
# one realm. This carries the password hashes of every pilot account — treat the file
# accordingly.
#
# Usage: scripts/backup-keycloak.sh [target-dir]      (default: ./data/keycloak-backup)
#        Keeps the last 7 archives.
#
# Restore: scripts/restore-keycloak.sh
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

dest="${1:-data/keycloak-backup}"

docker compose ps --status running --services 2>/dev/null | grep -qx postgres || {
  echo "Postgres is not running — start the stand first: scripts/up.sh" >&2
  exit 1
}

# 700/600 throughout: the archive is Keycloak's whole database, password hashes of every
# pilot account included. The default umask would leave it readable to every account on
# the host, which on an objekt is not just the operator.
mkdir -p "$dest"
chmod 700 "$dest" 2>/dev/null || true
archive="$dest/keycloak-$(date +%Y%m%d-%H%M%S).dump"

echo "dumping the keycloak database -> $archive ..."
# -Fc (custom format): compressed, and pg_restore can clean the target first.
# Written through the shell's own redirect so nothing but the dump reaches the file.
# Ownership is kept (no --no-owner): the tables belong to the `keycloak` role, and a
# restore that leaves them owned by `postgres` is NOT merely untidy. Keycloak's schema
# check reads information_schema, which shows a role only what it has privileges on — so
# an unprivileged Keycloak sees an empty database, liquibase decides the schema is new,
# and the first CREATE fails with "relation databasechangeloglock already exists". The
# IdP then does not start at all.
( umask 077 && docker compose exec -T postgres \
    pg_dump -U postgres -d keycloak -Fc > "$archive" ) || {
  rm -f -- "$archive"
  echo "pg_dump failed — no archive written." >&2
  exit 1
}

# The umask covers a fresh archive; this also pulls up anything an older version of this
# script left behind with laxer permissions.
chmod 600 "$dest"/keycloak-*.dump 2>/dev/null || true

# shellcheck disable=SC2012  # names are ours and carry no spaces
ls -1t "$dest"/keycloak-*.dump 2>/dev/null | tail -n +8 | while read -r old; do rm -f -- "$old"; done

echo "done:"
ls -lh "$dest"/keycloak-*.dump | tail -3

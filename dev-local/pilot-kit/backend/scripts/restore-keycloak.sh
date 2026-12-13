#!/usr/bin/env bash
# Put a backup-keycloak.sh dump back, replacing Keycloak's current database.
#
# Shipped as a script rather than as instructions in the README because the step in
# the middle drops every Keycloak table, and the place it would be typed by hand is
# an objekt, under time pressure, with the stand down.
#
# Everything in Keycloak goes back to the moment of the dump: accounts, passwords,
# sessions, and anything changed in the admin console since.
#
# Usage: scripts/restore-keycloak.sh [archive]   (default: the newest in ./data/keycloak-backup)
#        scripts/restore-keycloak.sh -y [archive]  to skip the confirmation
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

assume_yes=0
[[ "${1:-}" == "-y" ]] && { assume_yes=1; shift; }

archive="${1:-$(ls -1t data/keycloak-backup/keycloak-*.dump 2>/dev/null | head -1)}"
[[ -n "$archive" && -f "$archive" ]] || { echo "no archive to restore (looked in data/keycloak-backup)" >&2; exit 1; }

docker compose ps --status running --services 2>/dev/null | grep -qx postgres || {
  echo "Postgres is not running — start the stand first: scripts/up.sh" >&2
  exit 1
}

echo "restore $archive  ->  the keycloak database"
echo "Everything Keycloak holds now is discarded, including accounts created after that dump."
if [[ "$assume_yes" -eq 0 ]]; then
  read -r -p "type 'yes' to go ahead: " answer
  [[ "$answer" == "yes" ]] || { echo "cancelled."; exit 1; }
fi

# Keycloak is stopped for the restore: it caches schema and sessions, and pg_restore
# cannot drop a table another connection is holding. Only restarted if it was up, so
# running this on a stopped stand leaves it stopped.
was_running="$(docker compose ps --status running --services 2>/dev/null | grep -cx keycloak || true)"
[[ "$was_running" == "1" ]] && { echo "stopping keycloak ..."; docker compose stop keycloak >/dev/null; }

# --clean --if-exists: drop what the dump is about to re-create, and say nothing about
# objects that are not there (a restore into an empty database is the normal case after
# `docker compose down -v`). Restored as postgres, a superuser, which can hand every
# object back to the `keycloak` role the dump names as its owner.
#
# `|| failed=1` rather than letting `set -e` out here: an abort would leave Keycloak
# down, which is worse than a failed restore. Restart first, report after.
failed=0
docker compose exec -T postgres \
  pg_restore -U postgres -d keycloak --clean --if-exists < "$archive" || failed=1

[[ "$was_running" == "1" ]] && { echo "starting keycloak ..."; docker compose start keycloak >/dev/null; }
[[ "$failed" -eq 0 ]] || { echo "pg_restore failed — the database may be incomplete. Restore again, from another archive." >&2; exit 1; }

echo "restored. Keycloak needs about half a minute before it answers."

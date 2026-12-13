#!/usr/bin/env bash
# Generate ./.env from conf/.env.example with random secrets, pointed at the
# given public hostname/IP. Re-run is safe: it overwrites .env, but will not
# touch an existing one unless -f is given.
#
# Usage: scripts/gen-secrets.sh <public-hostname-or-ip> [--tls] [--voltd] [-f]
set -euo pipefail

# Everything this script creates holds a secret — .env carries the Postgres and Keycloak
# admin passwords, the OIDC client secret, the Better Auth secret and the PowerSync
# signing key. Written at the default umask they would be readable by every account on
# the host, which on an objekt is not only the operator. mv preserves the mode of the
# temporary file, so this covers the rewrites below too.
umask 077
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

host="${1:-}"
[[ -n "$host" ]] || { echo "Usage: $0 <public-hostname-or-ip> [--tls] [--voltd] [-f]" >&2; exit 1; }
shift || true
use_tls=0
use_voltd=0
force=0
for arg in "$@"; do
  case "$arg" in
    --tls) use_tls=1 ;;
    --voltd) use_voltd=1 ;;
    -f) force=1 ;;
  esac
done

if [[ -f .env && "$force" -ne 1 ]]; then
  echo ".env already exists — pass -f to overwrite." >&2
  exit 1
fi

# voltd needs the backend reachable over https: the issuer it fetches discovery
# and JWKS from is rejected by the backend itself unless it is https or loopback
# (RFC 8252 rule in isValidVoltdIssuer), and a rejected issuer silently turns the
# whole feature off rather than failing loudly. Refuse the combination here.
if [[ "$use_voltd" -eq 1 && "$use_tls" -ne 1 ]]; then
  echo "--voltd requires --tls: a non-loopback http:// issuer is refused and the" >&2
  echo "feature would start up silently disabled." >&2
  exit 1
fi

# One guard for all three secrets that are written once and never re-read:
# POSTGRES_PASSWORD and the two role passwords are applied by initdb, and
# conf/postgres/init-db/ is skipped entirely once the data directory exists —
# while Keycloak, which now lives in that same Postgres, reads realm.json on its
# first boot only, so a fresh client secret in .env would never reach it and the
# login would fail with nothing in either log to say why.
if [[ -d data/postgres ]]; then
  echo "Postgres already has a data directory (./data/postgres), so new passwords would" >&2
  echo "not reach it: the backend and PowerSync would stop being able to log in, and the" >&2
  echo "new OIDC client secret would never reach Keycloak's realm." >&2
  echo >&2
  echo "Change a password on a running stand with ALTER USER instead, or start the whole" >&2
  echo "stand over - which deletes ALL pilot data, every account included:" >&2
  echo "  docker compose down && rm -rf data/postgres" >&2
  exit 1
fi

rand_b64() { openssl rand -base64 "$1" | tr -d '\n'; }

better_auth_secret="$(rand_b64 32)"
powersync_secret="$(rand_b64 32)"
# Hex rather than base64 for BOTH database passwords: each is interpolated into a
# postgresql://user:PASSWORD@host URI (DATABASE_URL, PS_REPLICATION_URI,
# PS_STORAGE_URI), and a `/` or `+` out of base64 makes that string unparseable —
# the backend dies on "TypeError: Invalid URL" and retries "database not ready"
# thirty times, naming the database rather than the password.
postgres_password="$(openssl rand -hex 24)"
# The role PowerSync replicates as.
powersync_db_password="$(openssl rand -hex 24)"
# Keycloak's own login role. Hex for the same reason, and because KC_DB_PASSWORD
# travels through a JDBC URL on some deployments.
keycloak_db_password="$(openssl rand -hex 24)"
keycloak_admin_password="$(rand_b64 18)"
# The one account the realm ships with. Hex rather than base64 because a human reads
# this one out and types it into a login form once; `temporary` in realm.json makes
# Keycloak demand a new one on that first sign-in, so it never stays the password.
volt_admin_password="$(openssl rand -hex 12)"
# The realm's client secret is generated too, and written into BOTH .env and
# realm.json below. The committed placeholder is the same on every copy of the
# kit, and "remember to change it by hand in two files" is not a control.
oidc_client_secret="$(openssl rand -hex 16)"

# The JWK form of the PowerSync secret, for conf/powersync/config.yaml's `k`. base64URL:
# the standard alphabet's `+` and `/` are not valid in a JWK, and a key that merely fails
# to parse would take sync down without touching anything the operator can see.
powersync_secret_k="$(printf '%s' "$powersync_secret" | openssl base64 -A | tr '+/' '-_' | tr -d '=')"

if [[ "$use_tls" -eq 1 ]]; then
  public_url="https://${host}"
  keycloak_public_url="https://${host}:8444"
else
  public_url="http://${host}:3000"
  keycloak_public_url="http://${host}:8180"
fi

cp conf/.env.example .env
# Portable in-place sed (no -i suffix quirk juggling): write to temp, then move.
sed -e "s|^PUBLIC_URL=.*|PUBLIC_URL=${public_url}|" \
    -e "s|^KEYCLOAK_PUBLIC_URL=.*|KEYCLOAK_PUBLIC_URL=${keycloak_public_url}|" \
    -e "s|^VOLT_TLS_SERVER_NAME=.*|VOLT_TLS_SERVER_NAME=${host}|" \
    -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${postgres_password}|" \
    -e "s|^BETTER_AUTH_SECRET=.*|BETTER_AUTH_SECRET=${better_auth_secret}|" \
    -e "s|^POWERSYNC_JWT_SECRET=.*|POWERSYNC_JWT_SECRET=${powersync_secret}|" \
    -e "s|^POWERSYNC_JWT_K=.*|POWERSYNC_JWT_K=${powersync_secret_k}|" \
    -e "s|^POWERSYNC_DB_PASSWORD=.*|POWERSYNC_DB_PASSWORD=${powersync_db_password}|" \
    -e "s|^KEYCLOAK_DB_PASSWORD=.*|KEYCLOAK_DB_PASSWORD=${keycloak_db_password}|" \
    -e "s|^KEYCLOAK_ADMIN_PASSWORD=.*|KEYCLOAK_ADMIN_PASSWORD=${keycloak_admin_password}|" \
    -e "s|^VOLT_ADMIN_PASSWORD=.*|VOLT_ADMIN_PASSWORD=${volt_admin_password}|" \
    -e "s|^OIDC_CLIENT_SECRET=.*|OIDC_CLIENT_SECRET=${oidc_client_secret}|" \
    .env > .env.tmp
mv .env.tmp .env

# Point the realm's client at the SAME origin as PUBLIC_URL. Keycloak matches
# redirect_uri exactly, so a realm left on http://localhost:3000 refuses the SSO
# callback with "Invalid parameter: redirect_uri" on every host that is not the
# operator's own laptop — i.e. every real pilot. webOrigins rides along for CORS.
#
# Matched on the URL's own shape rather than the literal localhost origin, so a
# second run with a different host name still repoints it.
sed -e "s|\"https\?://[^\"]*/v1/api/auth/sso/callback/sso\"|\"${public_url}/v1/api/auth/sso/callback/sso\"|g" \
    -e "s|\"https\?://[^\"]*/\*\"|\"${public_url}/*\"|g" \
    -e "s|\"https\?://[^\"/]*\"|\"${public_url}\"|g" \
    -e "s|\"secret\": \"[^\"]*\"|\"secret\": \"${oidc_client_secret}\"|" \
    -e "s|\"value\": \"[^\"]*\"|\"value\": \"${volt_admin_password}\"|" \
    conf/keycloak/realm.json > conf/keycloak/realm.json.tmp
mv conf/keycloak/realm.json.tmp conf/keycloak/realm.json
# The exception to the umask above: this file is bind-mounted into the Keycloak
# container, which runs as uid 1000 and is not the operator, so a 600 file it cannot
# read means the realm is never imported and nobody can log in at all.
#
# It now carries the seeded account's password until the first boot, so hand it to
# that uid and nobody else where we can. Where we cannot — chown needs root, and the
# operator often runs docker through a group — fall back to 644 and say so rather
# than leave a file Keycloak cannot read: an unreadable realm means nobody can log
# in at all, which is a worse outcome than a password readable by whoever already
# has a shell on this host.
if chown 1000 conf/keycloak/realm.json 2>/dev/null; then
  chmod 640 conf/keycloak/realm.json
else
  chmod 644 conf/keycloak/realm.json
  echo "note: could not chown conf/keycloak/realm.json to uid 1000, so it stays world-readable"
  echo "      until the first boot imports it. It holds VOLT_ADMIN_PASSWORD until then."
fi

if [ "$use_tls" -ne 1 ]; then
  # No terminator in front, so the SPA and Keycloak have to be reachable on the
  # LAN directly. Every other published port stays on loopback either way. The
  # template's line is rewritten rather than a second one appended: compose would
  # honour the last, but a file a human reads must not state it twice.
  sed -e "s|^VOLT_BIND_ADDR=.*|VOLT_BIND_ADDR=0.0.0.0|" .env > .env.tmp
  mv .env.tmp .env
  echo "NOTE: no --tls, so web and Keycloak are published on 0.0.0.0 in plain HTTP."
fi

echo "Wrote .env (PUBLIC_URL=${public_url}, KEYCLOAK_PUBLIC_URL=${keycloak_public_url})"
echo "Synced conf/powersync/config.yaml's HS256 key to the new POWERSYNC_JWT_SECRET."
echo "Repointed conf/keycloak/realm.json's redirect URIs at ${public_url} and gave"
echo "  the volt-app client a fresh secret (same value in .env and realm.json)."
echo "AI provider key was left as-is — see .env comments."
echo "The realm ships with ONE account: volt-admin, in group volt-admins."
echo "  Password: ${volt_admin_password}   (also VOLT_ADMIN_PASSWORD in .env)"
echo "  Keycloak demands a new one at the first sign-in - this is not the final password."
echo "Further accounts: the Keycloak admin console at ${keycloak_public_url}/admin"
echo "  (user 'admin', password in .env), then put each one in volt-admins /"
echo "  volt-avk / volt-kb as needed."

# The backend reaches its own public URL for desktop sign-in (it POSTs to its own
# /v1/api/auth/sign-in/sso through the TLS terminator), so with a private CA it has
# to trust that CA or the whole sign-in answers 500 — "self signed certificate in
# certificate chain". Only when the file is actually there: pointing
# NODE_EXTRA_CA_CERTS at a missing path buys a warning and no trust, and a publicly
# signed certificate needs none.
if [[ "$use_tls" -eq 1 && -f conf/certs/ca.crt ]]; then
  sed -e "s|^VOLT_BACKEND_EXTRA_CA=.*|VOLT_BACKEND_EXTRA_CA=/etc/volt/certs/ca.crt|" .env > .env.tmp
  mv .env.tmp .env
fi

if [[ "$use_voltd" -eq 1 ]]; then
  # voltd agent auto-discovery: merge the overlay and name the gateway. The
  # backend reads these from .env (its env_file), so they must not also appear in
  # the compose `environment:` block — see docker-compose.voltd.yml.
  cat >> .env <<EOF

# ============================================================
# voltd agent auto-discovery (added by gen-secrets.sh --voltd)
# ============================================================

# Merge docker-compose.voltd.yml on top of docker-compose.yml for every
# \`docker compose\` call. COMPOSE_PATH_SEPARATOR is required: compose defaults it
# to ';' on Windows, which would read the ':' below as part of a file name.
COMPOSE_FILE=docker-compose.yml:docker-compose.voltd.yml
COMPOSE_PATH_SEPARATOR=:

# voltd's public ACP endpoint. Unset/empty = feature off (no agents published,
# no relay route). Must be wss:// unless it is loopback.
VOLTD_URL=wss://${host}:8443/acp

# The \`iss\` our access tokens carry and the base voltd fetches
# /.well-known/openid-configuration + /voltd/jwks from. MUST equal
# \`issuer\` in voltd's [oidc.volt] block, including the /v1.
VOLTD_ISSUER=${public_url}/v1

# Dotted path to the group claim Keycloak emits (the realm's Group Membership
# mapper writes \`groups\`). Must equal \`claim_path\` in [oidc.volt].
VOLTD_GROUPS_CLAIM=groups
EOF

  # The backend's own TLS hop to voltd is made by Bun, whose root store knows
  # nothing about the pilot CA. Without this the roster call fails with "unable
  # to verify the first certificate" and no agent is ever published.
  sed -e "s|^VOLT_BACKEND_EXTRA_CA=.*|VOLT_BACKEND_EXTRA_CA=/etc/volt/certs/ca.crt.pem|" \
      .env > .env.tmp
  mv .env.tmp .env

  echo "voltd enabled: VOLTD_URL=wss://${host}:8443/acp, VOLTD_ISSUER=${public_url}/v1"
  echo "  1) scripts/gen-voltd-keys.sh   (ES256 keypair the tokens are signed with)"
  echo "  2) copy certs/out/ca.crt.pem into conf/certs/  (Bun must trust voltd's leaf)"
  echo "  3) on the voltd side: uncomment [oidc.volt], issuer = ${public_url}/v1"
fi

if [[ "$use_tls" -eq 1 ]]; then
  echo "TLS profile requested: put fullchain.pem + privkey.pem in conf/certs/ before 'up.sh --tls'."
fi

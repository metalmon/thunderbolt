#!/usr/bin/env bash
# Bring the pilot stack up. Usage: scripts/up.sh [--tls]
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

[[ -f .env ]] || { echo "No .env found — run scripts/gen-secrets.sh <host> first." >&2; exit 1; }

# Ask compose which images THIS .env resolves to, rather than keeping a second
# list here: the two drifted once already, and the symptom was a kit refusing to
# start over an image name it no longer uses.
missing=0
while read -r img; do
  [[ -n "$img" ]] || continue
  docker image inspect "$img" >/dev/null 2>&1 || { echo "MISSING image: $img — run scripts/load-images.sh first." >&2; missing=1; }
done < <(docker compose config --images)
[[ "$missing" -eq 0 ]] || exit 1

# The committed realm carries a placeholder where the OIDC client secret belongs, and
# `cp conf/.env.example .env` is a documented way to start — which would raise a stand
# whose backend authenticates to Keycloak with a secret published in this repository.
# gen-secrets replaces it; refusing here is what makes skipping it impossible rather
# than merely discouraged. (The shipped admin password is deliberately `admin`, and
# Keycloak demands a new one at the first sign-in — that one is not a placeholder.)
for placeholder in volt-dev-secret; do
  grep -qF "$placeholder" conf/keycloak/realm.json && {
    echo "conf/keycloak/realm.json still holds the shipped placeholder '$placeholder'." >&2
    echo "Run scripts/gen-secrets.sh <public-hostname-or-ip> first — starting now would" >&2
    echo "publish an account whose password is in the repository." >&2
    exit 1
  }
done

profile_args=()
if [[ "${1:-}" == "--tls" ]]; then
  profile_args=(--profile tls)
  grep -qE '^VOLT_TLS_SERVER_NAME=.+' .env || { echo "VOLT_TLS_SERVER_NAME is not set in .env — required for --tls." >&2; exit 1; }
  [[ -f conf/certs/fullchain.pem && -f conf/certs/privkey.pem ]] || { echo "conf/certs/fullchain.pem + privkey.pem are missing — required for --tls (see README-pilot-tls.md)." >&2; exit 1; }
  # A warning, not a refusal: a publicly signed certificate needs no extra CA. With a
  # private one it is not optional — desktop sign-in has the backend call its own
  # public URL, and an untrusted chain answers 500 there.
  grep -qE '^VOLT_BACKEND_EXTRA_CA=.+' .env || {
    echo "note: VOLT_BACKEND_EXTRA_CA is empty. If this certificate is signed by your own CA," >&2
    echo "      put its ca.crt.pem (or ca.crt) in conf/certs/ and set the variable, or sign-in fails" >&2
    echo "      with 'self signed certificate in certificate chain'." >&2
  }
fi

# ⚠ Наложения перечисляются ЗДЕСЬ, иначе их потеряет любой, кто возьмёт команду
# отсюда. 16.12 я поднял бэкенд одним `-f docker-compose.yml` — и `voltd.yml` с
# путями к ключам подписи и монтированием `conf/voltd-keys` отвалился. Бэкенд
# встал без ключей, выключил voltd молча, и `/v1/agents` начал отвечать пустым
# списком, который СТИРАЕТ агентов на устройствах. Искали втроём полвечера.
# Только voltd: это наложение ПРАВИТ существующую службу (добавляет бэкенду
# переменные и монтирование), и без него она встаёт покалеченной. Наложение
# мини-приложений сюда не входит намеренно — оно ДОБАВЛЯЕТ службы, и поднимать
# их за оператора, который их не просил, нельзя.
#
# ⚠ `if`, а не `[[ … ]] && …`: под `set -e` вторая форма завершила бы скрипт на
# площадке, где наложения нет, — последняя команда вернула бы единицу.
compose_files=(-f docker-compose.yml)
if [[ -f docker-compose.voltd.yml ]]; then
  compose_files+=(-f docker-compose.voltd.yml)
fi

docker compose "${compose_files[@]}" "${profile_args[@]}" up -d

source .env 2>/dev/null || true
echo
echo "==> URLs"
echo "App:       ${PUBLIC_URL:-http://localhost:3000}"
echo "Keycloak:  ${KEYCLOAK_PUBLIC_URL:-http://localhost:8180} (admin console: /admin, user admin)"
echo
echo "==> OTP / magic-link (email is log-only in this kit)"
echo "docker compose logs backend | grep -i -E 'otp|magic'"

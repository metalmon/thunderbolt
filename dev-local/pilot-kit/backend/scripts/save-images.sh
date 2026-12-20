#!/usr/bin/env bash
# Fill images/ from the images CI published, on a machine that HAS internet.
# The air-gapped host then runs load-images.sh and gets exactly the tags
# docker-compose.yml names by default — no .env override, no retagging.
#
#   scripts/save-images.sh 0.1.176
#
# Довод один — версия Вольта. Версия мини-аппа «Документы» СВОЯ, и она не
# спрашивается: её называет умолчание в docker-compose.miniapps.yml, чтобы
# цифра жила в комплекте одним местом.
#
# Run it from this kit, not from the repository: the archives land next to the
# compose file that will use them.
set -euo pipefail

version="${1:-}"
[[ -n "$version" ]] || { echo "usage: $0 <volt-version>, e.g. $0 0.1.176" >&2; exit 1; }

kit_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
images_dir="$kit_dir/images"
mkdir -p "$images_dir"

# ⚠ Версия панели «Документы» к версии Вольта НЕ привязана: это разные
# продукты с разным сроком жизни. Поэтому она вычитывается из умолчания
# в compose — второй довод у сценария развёл бы одну цифру по двум местам,
# и однажды комплект привёз бы образ, которого compose не называет.
miniapps="$kit_dir/docker-compose.miniapps.yml"
docs_version="$(sed -n 's|.*volt-docs:\${VOLT_DOCS_TAG:-\([^}]*\)}.*|\1|p' "$miniapps")"
[[ -n "$docs_version" ]] || { echo "не вычитал умолчание VOLT_DOCS_TAG из $miniapps" >&2; exit 1; }

# Image → archive name. Keep in step with load-images.sh|ps1, which checks for
# exactly these files, and with the defaults in docker-compose.yml.
pairs=(
  "ghcr.io/metalmon/thunderbolt/volt-frontend:${version}|volt-frontend.tar.gz"
  "ghcr.io/metalmon/thunderbolt/volt-backend:${version}|volt-backend.tar.gz"
  "quay.io/keycloak/keycloak:26.0|keycloak.tar.gz"
  "docker.io/journeyapps/powersync-service:1.31.1|powersync.tar.gz"
  "docker.io/library/postgres:18-alpine|postgres.tar.gz"
  "ghcr.io/metalmon/volt-onlyoffice-panel/volt-docs:${docs_version}|volt-docs.tar.gz"
)

for pair in "${pairs[@]}"; do
  image="${pair%%|*}"
  echo "==> docker pull $image"
  docker pull "$image"
done

for pair in "${pairs[@]}"; do
  image="${pair%%|*}"
  archive="${pair##*|}"
  echo "==> docker save $image -> $archive"
  docker save "$image" | gzip > "$images_dir/$archive"
  # Проверка в месте сборки, а не у заказчика: внутри обязан лежать
  # `manifest.json` самого образа. Вариант этого сценария для PowerShell
  # однажды упаковал вывод `docker save` ВТОРЫМ архивом, и `docker load`
  # отказал словами «does not contain a manifest.json» — то есть указал на
  # образ, тогда как виновата была упаковка. Суммы при этом сошлись: комплект
  # довезли ровно таким, каким собрали.
  tar -tzf "$images_dir/$archive" | grep -qx 'manifest.json' ||
    { echo "в $archive нет manifest.json: образ упакован неверно" >&2; exit 1; }
done

echo "==> images/:"
ls -lh "$images_dir"/*.tar.gz

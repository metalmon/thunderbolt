#!/usr/bin/env bash
# Fill images/ from the images CI published, on a machine that HAS internet.
# The air-gapped host then runs load-images.sh and gets exactly the tags
# docker-compose.yml names by default — no .env override, no retagging.
#
#   scripts/save-images.sh 0.1.176
#
# Run it from this kit, not from the repository: the archives land next to the
# compose file that will use them.
set -euo pipefail

version="${1:-}"
[[ -n "$version" ]] || { echo "usage: $0 <volt-version>, e.g. $0 0.1.176" >&2; exit 1; }

images_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/images"
mkdir -p "$images_dir"

# Image → archive name. Keep in step with load-images.sh|ps1, which checks for
# exactly these files, and with the defaults in docker-compose.yml.
pairs=(
  "ghcr.io/metalmon/thunderbolt/volt-frontend:${version}|volt-frontend.tar.gz"
  "ghcr.io/metalmon/thunderbolt/volt-backend:${version}|volt-backend.tar.gz"
  "quay.io/keycloak/keycloak:26.0|keycloak.tar.gz"
  "docker.io/journeyapps/powersync-service:1.31.1|powersync.tar.gz"
  "docker.io/library/postgres:18-alpine|postgres.tar.gz"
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
done

echo "==> images/:"
ls -lh "$images_dir"/*.tar.gz

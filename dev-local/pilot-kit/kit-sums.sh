#!/usr/bin/env bash
# Write SHA256SUMS for an assembled kit root — the file `vs` verifies before its
# first irreversible step.
#
# Usage: dev-local/pilot-kit/kit-sums.sh <kit root>
#
# The rules below are the installer's, not ours (its reader refuses the whole list
# on one bad line, so a list that is merely "mostly right" reports success over half
# a kit):
#   - paths are relative to the kit root, never absolute, never containing `..`;
#   - the list lives IN the kit root and is named SHA256SUMS;
#   - files the installer writes itself must NOT be listed, or the first run
#     invalidates the list: `journal/`, `install.state`, and SHA256SUMS itself;
#   - images are covered too — they are the weight, and a truncated archive
#     otherwise surfaces in the middle of an installation.
set -euo pipefail

# `--exclude <путь от корня>` можно повторять: тот, кто собирает комплект, решает
# сам, что в перечень не кладут. Умолчание — не исключать ничего: битым бывает
# именно большой файл, а время счёта установщик показывает полосой в байтах, так
# что лишняя минута будет видна, а не выглядеть зависанием.
excludes=()
root=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --exclude) excludes+=("${2:?--exclude ждёт путь}"); shift 2 ;;
    *) root="$1"; shift ;;
  esac
done
[[ -n "$root" && -d "$root" ]] || { echo "usage: $0 [--exclude <путь>]... <корень комплекта>" >&2; exit 1; }
cd "$root"

# A kit that carries a secret is worse than a kit that fails to verify: it goes to
# the customer. Refuse rather than quietly leaving them out of the list.
mapfile -t leaked < <(find . -type f \( -name '.env' -o -name '*.key' -o -name 'privkey*.pem' \) -printf '%P\n' 2>/dev/null || true)
if [[ "${#leaked[@]}" -gt 0 ]]; then
  echo "В корне комплекта лежит то, что заказчику не отдают:" >&2
  printf '  %s\n' "${leaked[@]}" >&2
  echo "Уберите и соберите перечень заново." >&2
  exit 1
fi
if [[ -d data ]]; then
  echo "В корне комплекта есть data/ — это состояние работающего стенда, а не поставка." >&2
  exit 1
fi

# ⚠ Исключается КОРНЕВОЙ перечень, а не любой файл с таким именем: `! -name`
# выбросил бы и вложенный SHA256SUMS соседнего комплекта, и тот уехал бы
# заказчику непроверенным — молча, потому что перечень при этом сходится.
find_args=(. -type f ! -path './SHA256SUMS' ! -path './install.state' ! -path './journal/*')
for e in ${excludes+"${excludes[@]}"}; do
  find_args+=(! -path "./${e%/}" ! -path "./${e%/}/*")
done

find "${find_args[@]}" -printf '%P\n' | LC_ALL=C sort | while read -r f; do
    printf '%s  %s\n' "$(sha256sum "$f" | cut -d' ' -f1)" "$f"
  done > SHA256SUMS

echo "SHA256SUMS: $(wc -l < SHA256SUMS) файлов"

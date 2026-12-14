#!/bin/sh
# Порождает страницу раздачи при старте края.
#
# Образ nginx сам выполняет всё из /docker-entrypoint.d перед запуском сервера,
# поэтому отдельного шага установки не нужно. Страница пишется ВНУТРЬ
# контейнера: каталог с файлами примонтирован только на чтение.
set -eu
sh /usr/local/bin/make-install-page.sh /srv/volt-apps /usr/share/nginx/install /etc/nginx/certs/ca.crt.pem ||
  echo 'страница раздачи не порождена; раздел /install/ будет пуст' >&2

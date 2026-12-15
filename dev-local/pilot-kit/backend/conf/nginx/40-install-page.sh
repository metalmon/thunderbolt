#!/bin/sh
# Порождает страницу раздачи при старте края.
#
# Образ nginx сам выполняет всё из /docker-entrypoint.d перед запуском сервера,
# поэтому отдельного шага установки не нужно. Страница пишется ВНУТРЬ
# контейнера: каталог с файлами примонтирован только на чтение.
set -eu

page=/usr/share/nginx/install
apps=/srv/volt-apps

# ⚠ Корень КОПИРУЕМ в каталог страницы, а не раздаём из каталога сертификатов.
# Там же лежит privkey.pem, и раздел, отдающий тот каталог целиком, отдал бы и
# закрытый ключ. Копируем ровно один файл — отдать больше нечего.
#
# Имя не зашито: на одних площадках `ca.crt.pem`, на других `ca.crt`.
ca=''
for candidate in /etc/nginx/certs/ca.crt.pem /etc/nginx/certs/ca.crt; do
  if [ -f "$candidate" ]; then
    mkdir -p "$page/ca"
    cp "$candidate" "$page/ca/"
    ca="$page/ca/$(basename "$candidate")"
    # Тот же корень под ОДНИМ именем — его просит раздел /acp, которому нужно
    # проверять сертификат демона, а имя файла у площадок разное.
    cp "$candidate" /etc/nginx/volt-ca.pem
    break
  fi
done

sh /usr/local/bin/make-install-page.sh "$apps" "$page" "$ca" ||
  echo 'страница раздачи не порождена; раздел /install/ будет пуст' >&2

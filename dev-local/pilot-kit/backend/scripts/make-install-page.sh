#!/bin/sh
# Порождает страницу раздачи программ из содержимого каталога.
#
# Использование:
#   make-install-page.sh <каталог файлов> <каталог страницы> [<файл корня>]
#   make-install-page.sh --self-check
set -eu

# --- самопроверка -----------------------------------------------------------
self_check() {
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  mkdir -p "$work/files" "$work/page"

  printf 'win' > "$work/files/Volt_0.1.176_x64-setup.exe"
  # Пробел и кириллица в имени — на них ломается и ссылка, и разметка.
  printf 'apk' > "$work/files/Вольт мобильный 0.1.176.apk"
  printf 'nope' > "$work/files/readme.txt"

  generate "$work/files" "$work/page" ""
  page="$work/page/index.html"

  grep -q 'Volt_0.1.176_x64-setup.exe' "$page" || fail 'нет строки про установщик Windows'
  grep -q 'apk' "$page" || fail 'нет строки про APK'
  grep -q 'readme.txt' "$page" && fail 'посторонний файл попал в список'

  sum="$(sha256sum "$work/files/Volt_0.1.176_x64-setup.exe" | cut -c1-64)"
  grep -q "$sum" "$page" || fail 'сумма на странице не совпадает с файлом'

  grep -q '%20' "$page" || fail 'имя с пробелом не закодировано в ссылке'

  rm "$work/files/Volt_0.1.176_x64-setup.exe"
  generate "$work/files" "$work/page" ""
  grep -q 'Volt_0.1.176_x64-setup.exe' "$page" && fail 'удалённый файл остался в списке'

  rm -f "$work/files"/*
  generate "$work/files" "$work/page" ""
  grep -q '<html' "$page" || fail 'пустой каталог не дал страницы'

  echo 'самопроверка пройдена'
}

fail() {
  echo "самопроверка: $1" >&2
  exit 1
}

# --- вспомогательное ---------------------------------------------------------

# Экранирование того, что идёт в разметку.
esc() {
  printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g; s/"/\&quot;/g'
}

# Кодирование имени для ссылки. Побайтно: имена бывают с пробелами и кириллицей,
# а посимвольный разбор в оболочке на многобайтных знаках врёт.
urlencode() {
  # Побайтно: имена бывают с пробелами и кириллицей, а посимвольный разбор
  # в оболочке на многобайтных знаках врёт.
  #
  # BusyBox od разбивает вывод не так, как GNU, и в цикл попадали пустые
  # поля: printf на них падает «invalid number». Поэтому сжимаем все
  # пробельные подряд И пропускаем пустое явно.
  printf '%s' "$1" | od -An -tx1 | tr -s ' \t\n' '\n' | while read -r h; do
    [ -n "$h" ] || continue
    d=$(printf '%d' "0x$h")
    if { [ "$d" -ge 48 ] && [ "$d" -le 57 ]; } ||
       { [ "$d" -ge 65 ] && [ "$d" -le 90 ]; } ||
       { [ "$d" -ge 97 ] && [ "$d" -le 122 ]; } ||
       [ "$d" -eq 46 ] || [ "$d" -eq 45 ] || [ "$d" -eq 95 ]; then
      printf "\\$(printf '%03o' "$d")"
    else
      printf '%%%s' "$h"
    fi
  done
}

human_size() {
  awk -v b="$1" 'BEGIN {
    if (b >= 1048576) printf "%.0f МБ", b / 1048576;
    else if (b >= 1024) printf "%.0f КБ", b / 1024;
    else printf "%d Б", b;
  }'
}

# Название программы по имени файла — человеку, а не машине.
app_title() {
  case "$1" in
    *.exe|*.msi) printf 'Клиент для Windows' ;;
    *.apk)       printf 'Клиент для Android' ;;
    *.deb)       printf 'Клиент для Linux (deb)' ;;
    *.rpm)       printf 'Клиент для Linux (rpm)' ;;
    *.AppImage)  printf 'Клиент для Linux (AppImage)' ;;
    *)           printf 'Программа' ;;
  esac
}

# --- порождение -------------------------------------------------------------
generate() {
  files_dir="$1"
  page_dir="$2"
  ca_file="${3:-}"
  mkdir -p "$page_dir"
  out="$page_dir/index.html"

  rows=''
  # Два уровня вглубь: установщики кладут и в подкаталог версии.
  #
  # ⚠ Список идёт через файл, а не через `for f in $(find …)`: подстановка
  # разрывает имена по пробелам, и «Вольт мобильный 0.1.176.apk» превращается в
  # три несуществующих файла. И не через конвейер в `while`: тот уходит в
  # подоболочку, и накопленные строки пропадают.
  # Порядок намеренный, а не по алфавиту: Windows первым, за ним Android, потом
  # всё остальное. По алфавиту Android оказывался выше, и порядок менялся бы от
  # имени файла.
  list="$(mktemp)"
  find "$files_dir" -maxdepth 2 -type f 2>/dev/null | while IFS= read -r p; do
    case "$p" in
      *.exe|*.msi) printf '1	%s
' "$p" ;;
      *.apk)       printf '2	%s
' "$p" ;;
      *)           printf '3	%s
' "$p" ;;
    esac
  done | sort | cut -f2- > "$list"
  while IFS= read -r f; do
    case "$f" in
      *.exe|*.msi|*.deb|*.rpm|*.apk|*.AppImage) ;;
      *) continue ;;
    esac
    name="$(basename "$f")"
    size="$(human_size "$(wc -c < "$f")")"
    when="$(stat -c '%y' "$f" 2>/dev/null | cut -d' ' -f1 | awk -F- '{printf "%s.%s.%s", $3, $2, $1}' || echo '')"
    # Версия — первое, что похоже на неё в имени файла. Нет такого — строка
    # просто без версии, выдумывать нечего.
    ver="$(printf '%s' "$name" | grep -oE '[0-9]+[.][0-9]+[.][0-9]+' | head -1 || true)"
    [ -n "$ver" ] && ver="версия $ver · "
    sum="$(sha256sum "$f" | cut -c1-64)"
    short="$(printf '%s' "$sum" | cut -c1-4)…$(printf '%s' "$sum" | cut -c61-64)"
    href="files/$(urlencode "$name")"
    rows="$rows      <li class=\"row\">
        <div><b>$(esc "$(app_title "$name")")</b><div class=\"meta\">$ver$size · $when · sha256 <span title=\"$sum\">$short</span></div></div>
        <a class=\"btn\" href=\"$href\" download title=\"$(esc "$name")\">Скачать</a>
      </li>
"
  done < "$list"
  rm -f "$list"

  # Адрес вводит человек: он задаётся НА СБОРКУ, и в наших сборках пуст.
  # Утверждать «уже вписан» нельзя — это и была неправда на странице.
  addr_block=''
  if [ -n "${VOLT_PUBLIC_URL:-}" ]; then
    addr_block="  <div class=\"guide\">
    <h3>Адрес сервера</h3>
    <p>При первом запуске программа спросит адрес. Введите:</p>
    <p><code class=\"addr\">$(esc "$VOLT_PUBLIC_URL")</code></p>
    <p class=\"note\">Вход — по учётной записи вашей организации, тем же логином, что и на рабочем компьютере.</p>
  </div>
"
  fi

  ca_block=''
  if [ -n "$ca_file" ] && [ -f "$ca_file" ]; then
    ca_name="$(basename "$ca_file")"
    if command -v openssl >/dev/null 2>&1; then
      ca_mark="отпечаток $(openssl x509 -in "$ca_file" -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2 | cut -c1-17)…"
    else
      # ⚠ Без openssl отпечаток не посчитать. Показываем сумму ФАЙЛА и называем
      # её суммой файла: человек будет сверять, и назвать её отпечатком нельзя.
      ca_mark="сумма файла sha256 $(sha256sum "$ca_file" | cut -c1-8)…"
    fi
    ca_block="    <section>
      <h2>Корень доверия площадки</h2>
      <ul class=\"list\">
        <li class=\"row\">
          <div><b>Корневой сертификат</b><div class=\"meta\">$(esc "$ca_name") · $(human_size "$(wc -c < "$ca_file")") · $ca_mark</div></div>
          <a class=\"btn\" href=\"ca/$(urlencode "$ca_name")\" download>Скачать</a>
        </li>
      </ul>
      <p class=\"note\">В домене его раскладывают групповой политикой — ставить руками на каждой машине не нужно.</p>
    </section>
"
  fi

  cat > "$out" <<HTML
<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Установка программ «Вольт»</title>
<style>
  :root { --bg:#f5f2ee; --fg:#262120; --line:#e5dfd5; --strong:#393530; --on-strong:#faf8f5; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font-family: ui-sans-serif, system-ui, 'Segoe UI', Roboto, sans-serif; line-height:1.5; }
  main { max-width: 46rem; margin: 0 auto; padding: 2rem 1rem 4rem; }
  h1 { font-size: 1.5rem; margin: 0 0 .25rem; }
  h2 { font-size: 1.05rem; margin: 2rem 0 .75rem; }
  .sub { color:#6b6259; margin:0 0 1.5rem; }
  .list { list-style:none; margin:0; padding:0; }
  .row { display:flex; gap:1rem; align-items:center; justify-content:space-between; flex-wrap:wrap; padding:.9rem 0; border-top:1px solid var(--line); }
  .meta { color:#6b6259; font-size:.85rem; margin-top:.15rem; }
  .btn { background:var(--strong); color:var(--on-strong); text-decoration:none; padding:.5rem 1rem; border-radius:.6rem; white-space:nowrap; }
  .note { color:#6b6259; font-size:.9rem; }
  .guide { border:1px solid var(--line); border-radius:.9rem; padding:1rem 1.2rem; margin:.75rem 0; background:#faf8f5; }
  .guide h3 { margin:0 0 .5rem; font-size:1rem; }
  .guide ol { margin:0; padding-left:1.2rem; }
  .guide li { margin:.3rem 0; }
  .warn { border-left:3px solid #bfb4a3; padding-left:.8rem; margin:.6rem 0 0; }
  .addr { font-size:1.05rem; background:#efe9e0; padding:.35rem .6rem; border-radius:.4rem; user-select:all; }
  .empty { color:#6b6259; padding:.9rem 0; border-top:1px solid var(--line); }
</style>
</head>
<body><main>
  <h1>Установка программ «Вольт»</h1>
  <p class="sub">Скачайте нужное и поставьте по короткой подсказке ниже.</p>
$addr_block

  <section>
    <h2>Программы</h2>
    <ul class="list">
$(if [ -n "$rows" ]; then printf '%s' "$rows"; else printf '      <li class="empty">Пока ничего не выложено.</li>
'; fi)
    </ul>
  </section>

$ca_block
  <section>
    <h2>Как поставить</h2>

    <div class="guide">
      <h3>Windows</h3>
      <ol>
        <li>Скачайте установщик и запустите его.</li>
        <li>Windows покажет синее окно «Защитник Windows предотвратил запуск». Нажмите <b>«Подробнее»</b>, затем <b>«Выполнить в любом случае»</b>.</li>
        <li>Дождитесь окончания установки, откройте «Вольт» и введите адрес сервера, указанный выше.</li>
      </ol>
      <p class="warn note">Так Windows встречает любой редко скачиваемый файл: SmartScreen судит не по подписи, а по тому, сколько раз его уже ставили. Это не признак порчи — сверьте сумму рядом с кнопкой, если хотите убедиться.</p>
    </div>

    <div class="guide">
      <h3>Android</h3>
      <ol>
        <li><b>Сначала корневой сертификат</b>, потом приложение — иначе «Вольт» не подключится.</li>
        <li>Откройте скачанный сертификат: «Настройки» → «Безопасность» → «Шифрование и учётные данные» → «Установка сертификатов» → <b>«Сертификат центра сертификации»</b>.</li>
        <li>Поставьте приложение из файла APK, разрешив установку из этого источника.</li>
        <li>Откройте «Вольт» и введите адрес сервера, указанный выше.</li>
      </ol>
      <p class="warn note">Рядом есть похожий пункт «Сертификат пользователя для VPN и приложений». Он <b>не подходит</b>: установка пройдёт без ошибки, а подключения всё равно не будет.</p>
    </div>
  </section>
</main></body>
</html>
HTML
}

if [ "${1:-}" = '--self-check' ]; then
  self_check
  exit 0
fi

[ $# -ge 2 ] || { echo 'использование: make-install-page.sh <каталог файлов> <каталог страницы> [<файл корня>]' >&2; exit 2; }
generate "$1" "$2" "${3:-}"

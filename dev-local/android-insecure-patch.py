# Отключить проверку сертификата у WebView в ДЕМОНСТРАЦИОННОЙ сборке Android.
#
# Вызывается шагом build-all.yml при `android_trust: insecure` и правит ШАБЛОН
# wry, из которого порождается класс `RustWebViewClient`. Правим шаблон, а не
# порождённый файл: порождение идёт внутри самой сборки, и вклиниться между ним
# и компиляцией нельзя без второго прогона.
#
# ⚠ Что это делает: `onReceivedSslError` начинает отвечать `proceed()`, то есть
# приложение принимает ЛЮБОЙ сертификат. Это не расширение списка доверенных, а
# отказ от проверки: любой в той же сети подменит сервер. Такой файл существует
# ради показов и отладки и не отдаётся заказчику.
#
# ⚠ Заплата по чужому файлу: при обновлении wry форма шаблона может измениться.
# Поэтому здесь нет «тихого пропуска» — если якорь не найден ровно один раз,
# сборка останавливается с внятной причиной, а не выпускает APK, в котором
# проверка осталась включённой вопреки выбранному режиму.
import io
import sys

NL = chr(10)

OVERRIDE = NL.join(
    [
        '',
        '    // Fork (демонстрационная сборка): проверка сертификата отключена.',
        '    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {',
        '        handler.proceed()',
        '    }',
        '',
    ]
)

ANCHOR = 'class RustWebViewClient(webView: RustWebView, context: Context): WebViewClient() {'
IMPORT_ANCHOR = 'import android.net.Uri'
IMPORT_ADDED = 'import android.net.Uri' + NL + 'import android.net.http.SslError'


def main() -> int:
    if len(sys.argv) != 2:
        print('usage: android-insecure-patch.py <путь к RustWebViewClient.kt>', file=sys.stderr)
        return 2
    path = sys.argv[1]
    text = io.open(path, encoding='utf-8').read()

    if text.count(ANCHOR) != 1:
        print(
            'RustWebViewClient.kt изменил форму: объявление класса не найдено ровно один раз. '
            'Заплата для режима insecure больше не применима — проверьте обновление wry.',
            file=sys.stderr,
        )
        return 1
    if text.count(IMPORT_ANCHOR) != 1:
        print('RustWebViewClient.kt изменил форму: не найден импорт android.net.Uri.', file=sys.stderr)
        return 1
    if 'onReceivedSslError' in text:
        print('Заплата уже стоит — ничего не делаю.')
        return 0

    text = text.replace(IMPORT_ANCHOR, IMPORT_ADDED, 1)
    text = text.replace(ANCHOR, ANCHOR + OVERRIDE, 1)
    io.open(path, 'w', encoding='utf-8', newline='').write(text)
    print('проверка сертификата отключена в', path)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

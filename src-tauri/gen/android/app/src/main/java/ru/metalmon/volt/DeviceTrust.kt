package ru.metalmon.volt

import android.content.Context
import android.system.Os
import android.util.Base64
import android.util.Log
import java.io.File
import java.security.KeyStore
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

/*
 * Fork: сторона Rust доверяет тому же, чему доверяет устройство.
 *
 * В приложении два независимых набора доверенных корней. Вебвью слушается
 * `res/xml/network_security_config.xml`, где у нас заявлены системные корни И
 * установленные владельцем телефона. А клиент на Rust — `tauri-plugin-http`,
 * наш собственный `reqwest` и самообновление — собран с
 * `rustls-tls-native-roots` и читает ТОЛЬКО системное хранилище. Корни
 * владельца туда не попадают никогда: они живут в каталоге, недоступном
 * обычному приложению, и видны лишь через механизм проверки Android.
 *
 * Отсюда отказ, который и привёл к этому коду: телефон с установленным корнем
 * площадки открывает её в браузере, а приложение на окне «Подключиться к
 * своему серверу» отвечает «не удалось подключиться». Первый же запрос
 * приложения — проверка адреса — уходит через Rust.
 *
 * Лечение: снять набор корней у проверяющего и отдать его Rust переменной
 * окружения. `rustls-native-certs` читает `SSL_CERT_FILE` и на Android тоже;
 * плагин собирает клиента HTTP на каждый запрос, а `reqwest` подгружает корни
 * в момент сборки клиента, поэтому переменная, выставленная при запуске,
 * действует на всё последующее.
 *
 * ⚠ Почему источник — проверяющий по умолчанию, а не `KeyStore("AndroidCAStore")`.
 * `TrustManagerFactory` с доводом `null` отдаёт того проверяющего, который
 * Android УЖЕ применяет к этому приложению, то есть с учётом
 * `network_security_config.xml`. Значит сборка с входом `android_trust:
 * system-only` отдаст здесь только системные корни сама, и выбор заказчика
 * остаётся в одном месте — в файле настройки. Прямое чтение хранилища вернуло
 * бы корни владельца и там, где их велено не брать, то есть тихо отменило бы
 * этот выбор.
 *
 * ⚠ Это снимок, а не живое хранилище: корень, установленный при запущенном
 * приложении, увидится после перезапуска. Для площадки, где корень ставят один
 * раз до первого входа, это безразлично.
 */
private const val LOG_TAG = "VoltDeviceTrust"
private const val BUNDLE_NAME = "device-ca-bundle.pem"
private const val PEM_LINE = 64

/** Корни, которые Android применяет к ЭТОМУ приложению, с учётом настройки сети. */
private fun deviceTrustAnchors(): List<java.security.cert.X509Certificate> {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    val manager = factory.trustManagers.filterIsInstance<X509TrustManager>().firstOrNull()
    return manager?.acceptedIssuers?.toList() ?: emptyList()
}

/** Один сертификат в виде PEM: основание 64 по [PEM_LINE] знаков в строке. */
private fun StringBuilder.appendPem(der: ByteArray) {
    val body = Base64.encodeToString(der, Base64.NO_WRAP)
    append("-----BEGIN CERTIFICATE-----\n")
    var from = 0
    while (from < body.length) {
        val to = minOf(from + PEM_LINE, body.length)
        append(body, from, to).append('\n')
        from = to
    }
    append("-----END CERTIFICATE-----\n")
}

/**
 * Снять корни устройства, записать их списком и назвать файл в `SSL_CERT_FILE`.
 *
 * Возвращает ложь, если снять или записать не удалось, и в этом случае НИЧЕГО
 * не выставляет: приложение остаётся с прежним поведением (системные корни у
 * Rust), а не теряет доверие целиком. Пустой список здесь хуже отсутствия
 * файла — с ним не соединиться даже с публичным именем.
 */
fun installDeviceTrust(context: Context): Boolean {
    val anchors =
        try {
            deviceTrustAnchors()
        } catch (error: Exception) {
            Log.e(LOG_TAG, "не удалось снять корни устройства", error)
            return false
        }
    if (anchors.isEmpty()) {
        Log.e(LOG_TAG, "проверяющий не вернул ни одного корня — переменная не выставлена")
        return false
    }
    return try {
        val bundle = StringBuilder()
        anchors.forEach { bundle.appendPem(it.encoded) }
        val file = File(context.filesDir, BUNDLE_NAME)
        file.writeText(bundle.toString())
        Os.setenv("SSL_CERT_FILE", file.absolutePath, true)
        Log.i(LOG_TAG, "корней устройства: ${anchors.size}")
        true
    } catch (error: Exception) {
        Log.e(LOG_TAG, "не удалось записать список корней", error)
        false
    }
}

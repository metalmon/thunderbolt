package ru.metalmon.volt

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri

/**
 * Fork: поставщик, который ничего не поставляет — он существует ради срока
 * запуска.
 *
 * [installDeviceTrust] обязан отработать ДО первого запроса со стороны Rust,
 * иначе клиент HTTP успеет собраться со старым набором корней и правка будет
 * действовать через раз. Android создаёт поставщиков содержимого раньше
 * `Application.onCreate` и задолго до окна, поэтому это самое раннее место,
 * куда можно встать своим кодом.
 *
 * ⚠ Почему не `MainActivity`. Тот файл создаёт ветвь `fork/rebrand`
 * (переименование пакета), а эта правка живёт на `fork/dev`. Ветвь, правящая
 * файл, которого у неё нет, даёт либо чужую ответственность, либо конфликт при
 * сборке `master`. Манифест `fork/dev` правит и так — признаком
 * `networkSecurityConfig`, — поэтому и вход объявлен там.
 *
 * Отказ здесь не останавливает запуск: [installDeviceTrust] возвращает ложь и
 * пишет причину в журнал, приложение продолжает работать с прежним доверием.
 */
class DeviceTrustInitializer : ContentProvider() {
    override fun onCreate(): Boolean {
        context?.let { installDeviceTrust(it) }
        return true
    }

    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? = null

    override fun getType(uri: Uri): String? = null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0
}

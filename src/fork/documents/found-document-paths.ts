/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). New file — do not upstream. */

import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { getAttachment } from '@/lib/file-blob-storage'
import { isTauriDesktop } from '@/lib/platform'

/**
 * Пространство имён доставки найденного документа.
 *
 * ⚠⚠ Живёт здесь, в листе, потому что читать его обязаны ДВЕ стороны: та, что
 * адрес строит и разбирает (`file-search-sources`), и та, что обязана не пустить сюда
 * чужой uri (`outbound-resource-blob`). Две копии этой строки были бы тем же дефектом,
 * что уже стоил двух выводов ключа доставки, разошедшихся между собой.
 */
export const deliveryCallIdPrefix = 'files_source:'

/** Префикс, с которого uri доставки неизбежно начинается. */
export const deliveryUriPrefix = `mcp://${deliveryCallIdPrefix}`

/**
 * Адреса найденных документов: `localFileId` → путь документа на диске.
 *
 * ⚠ В карте лежит АДРЕС, а не содержимое. У документа, найденного в папках
 * пользователя, подлинник ровно один — файл на диске, достижимый через индекс по
 * пути; копии в хранилище вложений не остаётся ни на одном пути.
 * Замысел: docs/superpowers/specs/2026-12-23-found-documents-have-one-authority-design.md
 *
 * Живёт столько же, сколько страница, и восстанавливать её неоткуда не надо:
 * перезагрузка закрывает просмотр. Но писать её надо во всех местах, где адрес
 * известен, — иначе пути не окажется ровно там, где он обещан. Писателей три:
 * регистрация документа в реестре цитат, сборка (и перечитывание) ref'а доставки
 * и открытие просмотра. Все три зовут `rememberFoundDocument` через
 * `src/fork/citations/file-search-sources.ts`.
 */
const documentPaths = new Map<string, string>()

/** Запомнить, по какому пути лежит документ, который этот `localFileId` называет. */
export const rememberFoundDocument = (localFileId: string, documentPath: string): void => {
  documentPaths.set(localFileId, documentPath)
}

/** Путь документа, если этот `localFileId` — найденный документ, а не вложение. */
export const foundDocumentPath = (localFileId: string): string | undefined => documentPaths.get(localFileId)

/** Только для тестов: карта процессная, и соседний тест не должен видеть чужие адреса. */
export const forgetFoundDocuments = (): void => {
  documentPaths.clear()
}

/**
 * Документ на другом устройстве: сообщение с чипом синхронизируется, а индекс и
 * файл — нет. Молчаливый отказ здесь читался бы как пустой или сломанный документ.
 *
 * ⚠ Дескриптор, а не строка: модуль разбирается на импорте, и `t` тут приколотил бы
 * язык загрузки. Экспортирован, чтобы тест мог различить ДВА отказа — они говорят
 * человеку разное, и «просто бросило исключение» этого не проверяет.
 */
export const documentIsOnAnotherDevice = msg`Документ лежит на другом устройстве: он найден в папках того компьютера, и открыть его можно только там.`

/**
 * ⚠ Одна формулировка на два случая намеренно. Отказ индекса не позволяет
 * различить «документ переехал» и «папку отключили» — glossa в обоих случаях
 * просто не находит, что отдать, — а догадка здесь дороже перечисления. Точную
 * причину пишем в консоль, человеку называем обе.
 */
export const documentIsUnreadable = msg`Документ больше не читается с диска — возможно, он переехал или его папку отключили.`

/** Доставка без байтов и с байтами: ровно то, что отдаёт `file_search_source`. */
type Delivery = { name: string; mime: string; size: number; base64: string }

/**
 * Байты одного найденного документа — с диска, через индекс, в тот момент, когда
 * их попросили. Зовут это только просмотр и «Скачать».
 *
 * ⚠ Кеша нет намеренно (антицель замысла: «кеш блоба в памяти — тот же дубликат,
 * только невидимый»). Побочное следствие — и есть требование приёмки 3: документ,
 * изменённый на диске между двумя открытиями, во второй раз показан новым.
 *
 * @throws со словами, а не молча: на вебе и телефоне нативной стороны нет, а
 *   документ мог переехать или оказаться в отключённой папке. Пустой просмотр
 *   вместо отказа — антицель.
 */
export const loadFoundDocumentBlob = async (documentPath: string): Promise<Blob> => {
  if (!isTauriDesktop()) {
    throw new Error(i18n._(documentIsOnAnotherDevice))
  }
  const { invoke } = await import('@tauri-apps/api/core')
  try {
    const delivered = await invoke<Delivery>('file_search_source', { reference: documentPath, withBytes: true })
    const bytes = Uint8Array.from(atob(delivered.base64), (char) => char.charCodeAt(0))
    return new Blob([bytes], { type: delivered.mime })
  } catch (error) {
    console.error('[found-document] индекс не отдал документ', documentPath, error)
    throw new Error(i18n._(documentIsUnreadable))
  }
}

/**
 * Хранилище вложений и чтение документа с диска — вынесены, чтобы порядок был
 * проверяем тестом.
 *
 * ⚠ Оба поля необязательны, и умолчание берётся В МОМЕНТ ВЫЗОВА, а не замораживается
 * в объекте на разборе модуля. Замороженная ссылка пережила бы `spyOn(attachmentStorage,
 * 'getAttachment')` — им подменяют экспорт, а не захваченную копию, — и шесть
 * отрисовочных тестов просмотра упали бы молча, с виду из-за самой правки.
 */
export type LocalBlobDeps = {
  getAttachment?: (localFileId: string) => Promise<{ blob: Blob } | null | undefined>
  fetchFoundDocument?: (documentPath: string) => Promise<Blob>
}

/**
 * Байты локального файла — ОДИН вход для всех читателей хранилища: просмотра
 * (`useLocalDocumentBlob`) и меню чипа («Скачать», «Скачать и открыть»). Порядок
 * решается здесь, в одном месте, а не в каждом из них.
 *
 * ⚠⚠ Для `localFileId`, адрес которого известен, чтение идёт в индекс ВМЕСТО
 * хранилища, а НЕ после промаха по нему. Ключ копии выведен из пути документа и
 * потому стабилен навсегда: блоб, записанный прежней сборкой, живёт под тем же
 * ключом вечно. «Сперва хранилище, при промахе индекс» значит «старая копия
 * выигрывает всегда» — именно так вернулся бы дефект, когда под именем `.docx`
 * лежали байты сконвертированного PDF.
 *
 * @returns null, когда файла нет нигде. Для найденного документа отказ приходит
 *   исключением со словами — см. {@link loadFoundDocumentBlob}.
 */
export const localFileBlob = async (localFileId: string, deps: LocalBlobDeps = {}): Promise<Blob | null> => {
  const documentPath = foundDocumentPath(localFileId)
  if (documentPath) {
    return await (deps.fetchFoundDocument ?? loadFoundDocumentBlob)(documentPath)
  }
  const stored = await (deps.getAttachment ?? getAttachment)(localFileId)
  return stored?.blob ?? null
}

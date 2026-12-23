/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). See ./found-document-paths.ts. */

import { beforeEach, describe, expect, it } from 'bun:test'
import { i18n } from '@lingui/core'
import {
  documentIsOnAnotherDevice,
  documentIsUnreadable,
  forgetFoundDocuments,
  foundDocumentPath,
  loadFoundDocumentBlob,
  localFileBlob,
  rememberFoundDocument,
} from './found-document-paths'

const storeHolding = (id: string, blob: Blob) => ({
  getAttachment: async (asked: string) => (asked === id ? ({ blob } as never) : null),
})

/** Хранилище, которое кричит, если его вообще спросили. */
const storeThatMustNotBeRead = {
  getAttachment: async () => {
    throw new Error('хранилище вложений прочитали, хотя у документа есть адрес на диске')
  },
}

beforeEach(forgetFoundDocuments)

describe('соответствие localFileId → путь документа', () => {
  it('помнит адрес, записанный для файла, и не выдумывает чужих', () => {
    rememberFoundDocument('zc-00000001', 'Договоры/акт.docx')

    expect(foundDocumentPath('zc-00000001')).toBe('Договоры/акт.docx')
    expect(foundDocumentPath('zc-00000002')).toBeUndefined()
  })
})

describe('откуда берутся байты локального файла', () => {
  // ⚠⚠ Главный пункт приёмки (4): копия от прежней сборки ЛЕЖИТ в хранилище, а
  // файл на диске изменён — показан должен быть диск. Ключ копии выведен из пути
  // и потому вечен, так что «сперва хранилище, при промахе индекс» означает «та
  // копия выигрывает всегда» — ровно возврат дефекта 1.1.
  it('у найденного документа читает индекс ВМЕСТО хранилища, а не после промаха', async () => {
    rememberFoundDocument('zc-00000001', 'Договоры/акт.docx')
    const fromDisk = new Blob(['свежие байты с диска'])

    const got = await localFileBlob('zc-00000001', {
      ...storeThatMustNotBeRead,
      fetchFoundDocument: async (documentPath: string) => {
        expect(documentPath).toBe('Договоры/акт.docx')
        return fromDisk
      },
    })

    expect(got).toBe(fromDisk)
  })

  it('вложение без адреса по-прежнему читается из хранилища', async () => {
    const stored = new Blob(['вложение'])

    const got = await localFileBlob('att-1', {
      ...storeHolding('att-1', stored),
      fetchFoundDocument: async () => {
        throw new Error('за вложением ходили в индекс, а его там нет и быть не может')
      },
    })

    expect(got).toBe(stored)
  })

  it('файла нет ни там, ни там — отвечает «нет», а не пустым блобом', async () => {
    const got = await localFileBlob('att-missing', {
      getAttachment: async () => null,
      fetchFoundDocument: async () => {
        throw new Error('не должно звучать')
      },
    })

    expect(got).toBeNull()
  })
})

describe('честные отказы', () => {
  // Приёмка 8: сообщение с чипом синхронизируется, а нативной стороны на вебе и
  // телефоне нет. Пустой просмотр вместо слов — антицель раздела 4 замысла.
  //
  // ⚠⚠ Проверяется ИМЕННО ТО, ЧТО СКАЗАНО, а не «бросило исключение». Первая
  // редакция этого теста утверждала второе и прошла при СНЯТОМ затворе платформы:
  // без него `invoke` в тестовой среде падает сам, и дальше бросается другой
  // отказ — тоже Error, тоже с непустым текстом. Два отказа говорят человеку
  // разное, и различать их обязан тест.
  it('без нативной стороны говорит, что документ на другом устройстве', async () => {
    const refusal = await loadFoundDocumentBlob('Договоры/акт.docx').then(
      () => null,
      (error: unknown) => error,
    )

    expect(refusal).toBeInstanceOf(Error)
    expect((refusal as Error).message).toBe(i18n._(documentIsOnAnotherDevice))
    expect((refusal as Error).message).not.toBe(i18n._(documentIsUnreadable))
  })
})

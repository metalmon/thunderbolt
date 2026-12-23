/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { foundDocumentDelivery } from '@/fork/citations/file-search-sources'
import { forgetFoundDocuments, foundDocumentPath } from '@/fork/documents/found-document-paths'
import { deliverSource } from './source-delivery'

/**
 * Как доставка выглядит теперь: заметка, имя, тип и РАЗМЕР — и ни одного байта.
 * `base64` пуст не случайно, а потому что `file_search_source` его больше не шлёт:
 * у найденного документа подлинник один, файл на диске, и чипу с моделью байты не
 * нужны вовсе.
 */
const delivered = {
  note: 'отдан целиком: записка.docx',
  name: 'записка.docx',
  mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  size: 41237,
  base64: '',
}

beforeEach(forgetFoundDocuments)

describe('deliverSource', () => {
  it('собирает ref доставки сам, без байтов и без записи в хранилище', async () => {
    // ⚠⚠ Приёмка 1 и 5: чип рисуется, а в базе вложений записи под его
    // `localFileId` нет. Раньше ref приходил из `takeInMcpResult`, который этой
    // записью и занимался; с пустым `base64` он вернул бы ПУСТОЙ список — то есть
    // этот тест красен ровно тогда, когда доставка снова ходит через приём вложений.
    const delivery = foundDocumentDelivery('Договоры/записка.docx#2')

    const out = await deliverSource(delivered, delivery)

    expect(out.deliveredFiles).toHaveLength(1)
    const [ref] = out.deliveredFiles as Array<Record<string, unknown>>
    expect(ref.localFileId).toBe(delivery.localFileId)
    expect(ref.filename).toBe('записка.docx')
    expect(ref.mimeType).toBe(delivered.mime)
    expect(ref.uri).toBe(delivery.uri)
  })

  it('размер берётся у нативной стороны, а не считается по байтам', async () => {
    // ⚠ Байтов нет, значит размер больше неоткуда взять — его отдаёт Rust. Ноль
    // здесь означал бы чип, который обещает пустой файл.
    const delivery = foundDocumentDelivery('Договоры/записка.docx')

    const out = await deliverSource(delivered, delivery)

    expect((out.deliveredFiles as Array<Record<string, unknown>>)[0].size).toBe(41237)
  })

  it('модель читает заметку glossa, и только её', async () => {
    const out = await deliverSource(delivered, foundDocumentDelivery('Договоры/записка.docx'))

    expect(out.text).toBe(delivered.note)
    expect(JSON.stringify(out)).not.toContain('base64')
  })

  // ⚠⚠ Приёмка 1, вторая половина: записи под `localFileId` в базе вложений НЕТ.
  // Проверено по исходнику, а не через подменённое хранилище: писатель был ровно
  // один — `takeInMcpResult` внутри `deliverSource`, — и инвариант состоит в том,
  // что его там больше нет. `handOverPages` в том же файле приём вложений по-прежнему
  // зовёт (страницы — это картинки, у них локальная копия единственная), поэтому
  // смотрим тело именно доставки документа, а не весь файл.
  it('доставка документа не ходит в хранилище вложений', () => {
    const source = readFileSync(resolve(import.meta.dirname, 'source-delivery.ts'), 'utf-8')
    const at = source.indexOf('export const deliverSource')
    const body = source.slice(at, source.indexOf('export const handOverPages'))

    expect(at).toBeGreaterThan(0)
    expect(body).not.toContain('takeInMcpResult')
    expect(body).not.toContain('putAttachment')
  })

  it('сборка ref-а записывает адрес документа — второй из трёх писателей', async () => {
    // ⚠⚠ Без этого цитата, разрешённая через `deliveredFiles` (она не несёт
    // `fileSearchReference`), осталась бы без пути — приёмка 6.
    const delivery = foundDocumentDelivery('Договоры/записка.docx#2')

    await deliverSource(delivered, delivery)

    expect(foundDocumentPath(delivery.localFileId)).toBe('Договоры/записка.docx')
  })
})

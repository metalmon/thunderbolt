/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import { asMcpResult, deliverSource, noteFor } from './source-delivery'

const delivered = {
  note: 'отдан целиком: записка.docx',
  name: 'записка.docx',
  mime: 'application/msword',
  base64: 'UEsDBA==',
}

describe('asMcpResult', () => {
  it('кладёт байты ресурсной частью, как их берёт приём вложений', () => {
    const part = asMcpResult(delivered).content[1] as {
      type: string
      resource: { blob: string; mimeType: string; uri: string }
    }

    expect(part.type).toBe('resource')
    expect(part.resource.blob).toBe(delivered.base64)
    expect(part.resource.mimeType).toBe(delivered.mime)
  })

  it('имя документа доезжает последним куском uri — из него приём берёт имя файла', () => {
    const part = asMcpResult(delivered).content[1] as { resource: { uri: string } }

    expect(part.resource.uri.split('/').pop()).toBe('записка.docx')
  })

  it('строка о выдаче идёт текстом, чтобы модель её прочитала', () => {
    expect(asMcpResult(delivered).content[0]).toEqual({ type: 'text', text: delivered.note })
  })
})

describe('noteFor', () => {
  it('когда файл дошёл, модель читает строку glossa', () => {
    expect(noteFor({ files: [{}], output: {} }, delivered)).toBe(delivered.note)
  })

  it('когда хранилище отказало, модель НЕ говорит, что документ отдан', () => {
    const refusal = 'files_source: the file is larger than 10 MiB and was not stored'
    const answer = noteFor({ files: [], output: { intake: { notes: [refusal] } } }, delivered)

    expect(answer).toBe(refusal)
    expect(answer).not.toBe(delivered.note)
  })

  it('отказ без объяснения всё равно называет документ недоставленным', () => {
    const answer = noteFor({ files: [], output: {} }, delivered)

    expect(answer).toContain(delivered.name)
    expect(answer).not.toBe(delivered.note)
  })
})

describe('deliverSource', () => {
  it('отдаёт вывод, из которого рисуется чип, а не голую строку', async () => {
    const out = (await deliverSource(delivered, 'call-1')) as { text: string; deliveredFiles: unknown[] }

    // Чип в сообщении рисуется по `deliveredFiles` у вывода инструмента
    // (`isDeliveredToolPart`, src/components/chat/assistant-message.tsx).
    expect(Array.isArray(out.deliveredFiles)).toBe(true)
    expect(typeof out.text).toBe('string')
  })

  it('когда ничего не доставлено, текст НЕ выдаёт файл за отправленный', async () => {
    const out = (await deliverSource(delivered, 'call-2')) as { text: string; deliveredFiles: unknown[] }

    if (out.deliveredFiles.length === 0) {
      expect(out.text).not.toBe(delivered.note)
      expect(out.text).toContain(delivered.name)
    }
  })
})

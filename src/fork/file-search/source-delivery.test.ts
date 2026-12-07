/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import { asMcpResult } from './source-delivery'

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

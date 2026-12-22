/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'

import { deliveredLocalFileId, filenameFromUri } from '@/fork/zeroclaw/outbound-resource-blob'
import { intakeUri } from '@/fork/mcp/resource-intake'
import { asMcpResult } from '@/fork/file-search/source-delivery'
import { safeFileNameString } from '@/lib/safe-file-name'
import type { SourceMetadata } from '@/types/source'
import {
  composeCitationPlaceholders,
  documentKeyOf,
  documentPathOf,
  fileSearchCitationNote,
  foundDocumentDelivery,
  isLocalDocumentSource,
  joinSystemNotes,
  labelReadAnswer,
  labelSearchAnswer,
  localDocumentCitation,
  type SourceRegistry,
} from './file-search-sources'

const registry = (priorSources: SourceMetadata[] = []): SourceRegistry => ({ sources: [], priorSources })

/** One hit as glossa renders it: `path#ord · location · snippet`. */
const hit = (reference: string, snippet: string) => `${reference} · Раздел 1 · ${snippet}`

describe('нумера в выдаче поиска', () => {
  it('помечает каждый документ и не трогает прозу вокруг', () => {
    const reg = registry()
    const out = labelSearchAnswer(
      [
        hit('Отчёты/год.pdf#3', 'выручка'),
        hit('Приказы/п-12.docx#1', 'назначить'),
        '',
        'match profile: выручка=2',
      ].join('\n'),
      reg,
    )
    const lines = out.split('\n')
    expect(lines[0]).toEndWith('[Source 1] (cite as [1])')
    expect(lines[1]).toEndWith('[Source 2] (cite as [2])')
    expect(lines[3]).toBe('match profile: выручка=2')
    expect(reg.sources.map((source) => source.url)).toEqual([
      'file-search://Отчёты/год.pdf',
      'file-search://Приказы/п-12.docx',
    ])
  })

  it('два куска одного документа — один номер и одна запись', () => {
    const reg = registry()
    const out = labelSearchAnswer([hit('а/док.pdf#1', 'раз'), hit('а/док.pdf#7', 'два')].join('\n'), reg)
    expect(out.split('\n').every((line) => line.endsWith('[Source 1] (cite as [1])'))).toBe(true)
    expect(reg.sources).toHaveLength(1)
  })

  it('нумерация одна с веб-источниками хода', () => {
    const reg: SourceRegistry = {
      sources: [{ index: 1, url: 'https://example.com/a', title: 'A', toolName: 'search' }],
      priorSources: [],
    }
    labelSearchAnswer(hit('а/док.pdf#1', 'раз'), reg)
    expect(reg.sources[1].index).toBe(2)
  })

  it('документ из прошлого хода сохраняет свой номер', () => {
    const reg = registry([
      { index: 4, url: 'file-search://а/док.pdf', title: 'док.pdf', toolName: 'file_search' },
      { index: 5, url: 'https://example.com/b', title: 'B', toolName: 'search' },
    ])
    const out = labelSearchAnswer(hit('а/док.pdf#2', 'раз'), reg)
    expect(out).toEndWith('[Source 4] (cite as [4])')
  })

  it('чтение куска берёт номер своего документа', () => {
    const reg = registry()
    labelSearchAnswer(hit('а/док.pdf#1', 'раз'), reg)
    const read = labelReadAnswer('текст куска', 'а/док.pdf#9', reg)
    expect(read.split('\n')[0]).toBe('[Source 1] (cite as [1])')
    expect(reg.sources).toHaveLength(1)
  })

  it('порядковый номер срезается, а `#` в имени — нет', () => {
    expect(documentPathOf('а/док.pdf#12')).toBe('а/док.pdf')
    expect(documentPathOf('а/отчёт #3.docx')).toBe('а/отчёт #3.docx')
    expect(documentKeyOf('а/док.pdf')).toBe('file-search://а/док.pdf')
  })
})

describe('ключ доставки', () => {
  it('запись указывает туда же, куда ляжет блоб', () => {
    // ⚠ Антицель «пометка есть, а `localFileId` указывает в пустоту». Ключ считается
    // через ТУ ЖЕ цепочку, которой его считает доставка: uri из `asMcpResult`, имя из
    // него же, и хеш.
    const { callId, fileName, localFileId } = foundDocumentDelivery('Папка/отчёт.docx#2')
    const delivered = { note: '', name: 'что-угодно.docx', mime: '', base64: '' }
    const { resource } = asMcpResult(delivered, fileName).content[1] as { resource: { uri: string } }
    const uri = resource.uri
    expect(deliveredLocalFileId(intakeUri(callId, 0, safeFileNameString(filenameFromUri(uri))))).toBe(localFileId)
    expect(localFileId).not.toBe('')
  })

  it('кусок и документ дают один ключ', () => {
    expect(foundDocumentDelivery('а/док.pdf#3').localFileId).toBe(foundDocumentDelivery('а/док.pdf').localFileId)
  })
})

describe('цитата найденного документа', () => {
  const found: SourceMetadata = {
    index: 2,
    url: 'file-search://Папка/отчёт.docx',
    title: 'отчёт.docx',
    siteName: 'DOCX',
    localFileId: 'abc123',
    toolName: 'file_search',
  }

  it('без адреса — значок сайта запрашивать нечего', () => {
    // ⚠⚠ Ровно этим шов и оправдан: по веб-ветви `deriveFaviconUrl` отправил бы <img>
    // на `file-search://…`, то есть путь документа ушёл бы в DNS контура.
    expect(isLocalDocumentSource(found)).toBe(true)
    const citation = localDocumentCitation(found, true)
    expect(citation.url).toBe('')
    expect(citation.favicon).toBeUndefined()
    expect(citation.localFileSideview).toBe(true)
  })

  it('несёт путь, чтобы нажатие смогло достать байты', () => {
    expect(localDocumentCitation(found, true).fileSearchReference).toBe('Папка/отчёт.docx')
  })

  it('у вложения пути нет: его байты уже лежат', () => {
    const attachment: SourceMetadata = { ...found, url: '', toolName: 'attachment' }
    expect(isLocalDocumentSource(attachment)).toBe(true)
    expect(localDocumentCitation(attachment, true).fileSearchReference).toBeUndefined()
  })

  it('веб-источник остаётся веб-источником', () => {
    expect(isLocalDocumentSource({ index: 1, url: 'https://a/b', title: 'A', toolName: 'search' })).toBe(false)
  })
})

describe('состав разрешателей', () => {
  /** A stand-in resolver: claims the numbers it is given and leaves the rest. */
  const resolver = (owned: readonly number[], tag: string) => (text: string, startKey: number) => {
    const citations = new Map<number, never[]>()
    let nextKey = startKey
    const fullText = text.replace(/\[(\d+)\]/g, (match, digits: string) => {
      if (!owned.includes(parseInt(digits, 10))) {
        return match
      }
      const key = nextKey++
      citations.set(key, [] as never[])
      return `{{CITE:${key}:${tag}}}`
    })
    return { fullText, citations }
  }

  it('номер, который первый не знает, достаётся второму', () => {
    // Приёмка 5: ход с доставкой И цитатой найденного — разрешились ОБА, каждый в своё.
    const build = composeCitationPlaceholders([resolver([1], 'delivered'), resolver([2, 3], 'registry')])!
    const { fullText, citations } = build('раз [1] два [2] три [3]', 0)
    expect(fullText).toBe('раз {{CITE:0:delivered}} два {{CITE:1:registry}} три {{CITE:2:registry}}')
    expect(citations.size).toBe(3)
  })

  it('старшинство сохранено: спорный номер берёт первый', () => {
    // Приёмка 6: регрессия, которую легко внести — переставить разрешатели местами.
    const build = composeCitationPlaceholders([resolver([1], 'delivered'), resolver([1], 'registry')])!
    expect(build('раз [1]', 0).fullText).toBe('раз {{CITE:0:delivered}}')
  })

  it('без разрешателей — null, и текст не трогают', () => {
    expect(composeCitationPlaceholders([null, null])).toBeNull()
  })

  it('единственный разрешатель проходит насквозь', () => {
    const only = resolver([1], 'registry')
    expect(composeCitationPlaceholders([null, only, null])).toBe(only)
  })
})

describe('строка в запросе', () => {
  it('есть, когда набор предложен', () => {
    expect(fileSearchCitationNote(true)).toContain('files_search')
  })

  it('и нет, когда папок нет — запрос прежний', () => {
    expect(fileSearchCitationNote(false)).toBeNull()
  })

  it('две заметки хода делят один слот, и ни одной — это null', () => {
    expect(joinSystemNotes([null, null])).toBeNull()
    expect(joinSystemNotes(['одна', null])).toBe('одна')
    expect(joinSystemNotes(['одна', 'вторая'])).toBe('одна\n\nвторая')
  })
})

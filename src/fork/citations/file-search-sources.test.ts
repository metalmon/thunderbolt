/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it } from 'bun:test'

import { deliveredLocalFileId, filenameFromUri } from '@/fork/zeroclaw/outbound-resource-blob'
import { intakeUri } from '@/fork/mcp/resource-intake'
import { forgetFoundDocuments, foundDocumentPath } from '@/fork/documents/found-document-paths'
import type { LocalDocumentCitationSource } from '@/fork/zeroclaw/delivered-citations'
import { safeFileNameString } from '@/lib/safe-file-name'
import type { SourceMetadata } from '@/types/source'
import {
  composeCitationPlaceholders,
  documentAddressOf,
  documentKeyOf,
  documentPathOf,
  foundDocumentDelivery,
  foundDocumentPathFromUri,
  isLocalDocumentSource,
  labelReadAnswer,
  labelSearchAnswer,
  localDocumentCitation,
  rememberDeliveredRef,
  type SourceRegistry,
} from './file-search-sources'

beforeEach(forgetFoundDocuments)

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
    // через ТУ ЖЕ цепочку, которой его считает доставка: uri, построенный здесь же,
    // имя из него, и хеш.
    const { uri, localFileId } = foundDocumentDelivery('Папка/отчёт.docx#2')

    expect(deliveredLocalFileId(uri)).toBe(localFileId)
    expect(safeFileNameString(filenameFromUri(uri))).toBe('отчёт.docx')
    expect(localFileId).not.toBe('')
  })

  it('кусок и документ дают один ключ', () => {
    expect(foundDocumentDelivery('а/док.pdf#3').localFileId).toBe(foundDocumentDelivery('а/док.pdf').localFileId)
  })
})

describe('адрес документа обратно из uri доставки', () => {
  // ⚠⚠ Это ОБРАТНАЯ сторона `foundDocumentDelivery`, и обе обязаны жить рядом:
  // вторая копия вывода ключа уже стоила дефекта. Тест идёт по кругу — путь в uri
  // и обратно, — чтобы расхождение между ними было видно сразу.
  it('выводит путь, в котором сам есть слэши', () => {
    const { uri } = foundDocumentDelivery('Договоры/2026/акт № 7.docx#4')

    expect(foundDocumentPathFromUri(uri)).toBe('Договоры/2026/акт № 7.docx')
  })

  it('выводит путь без единого слэша', () => {
    const { uri } = foundDocumentDelivery('записка.docx')

    expect(foundDocumentPathFromUri(uri)).toBe('записка.docx')
  })

  it('чужой uri адресом не притворяется', () => {
    expect(foundDocumentPathFromUri(intakeUri('deliver_file-7f3a', 0, 'акт.docx'))).toBeNull()
    expect(foundDocumentPathFromUri('')).toBeNull()
  })

  it('ref доставки кладёт адрес в соответствие, и ключ сходится', () => {
    const { uri, localFileId, fileName } = foundDocumentDelivery('Договоры/акт.docx')

    rememberDeliveredRef({ localFileId, uri, filename: fileName })

    expect(foundDocumentPath(localFileId)).toBe('Договоры/акт.docx')
  })

  it('⚠ чужой ключ к адресу не привязывается', () => {
    // Страховка вторым слоём. uri тут настоящий, а ключ — нет: так выглядит и
    // попытка перевесить чужой файл на адрес документа, и расхождение двух выводов
    // ключа — дефект, который в этом файле уже был.
    const { uri } = foundDocumentDelivery('Договоры/акт.docx')

    rememberDeliveredRef({ localFileId: 'zc-deadbeef', uri, filename: 'акт.docx' })

    expect(foundDocumentPath('zc-deadbeef')).toBeUndefined()
  })

  it('ref не из files_source соответствие не засоряет', () => {
    const uri = intakeUri('deliver_file-7f3a', 0, 'акт.docx')

    rememberDeliveredRef({ localFileId: 'zc-deadbeef', uri, filename: 'акт.docx' })

    expect(foundDocumentPath('zc-deadbeef')).toBeUndefined()
  })
})

describe('какой адрес открывает цитата', () => {
  const metaOf = (fileId: string) => ({ fileId, fileName: 'акт.docx' })
  const citation = (fileId: string, fileSearchReference?: string): LocalDocumentCitationSource => ({
    id: `${fileId}:акт.docx`,
    title: 'акт.docx',
    url: '',
    siteName: 'DOCX',
    isPrimary: true,
    documentMeta: metaOf(fileId),
    localFileSideview: true,
    fileSearchReference,
  })

  it('цитата из реестра несёт путь сама, и порядковый номер куска отброшен', () => {
    // Приёмка 2: после перезапуска соответствие пусто, а `fileSearchReference`
    // сохранён вместе с сообщением — этого и довольно.
    expect(documentAddressOf(citation('zc-00000001', 'Договоры/акт.docx#9'))).toBe('Договоры/акт.docx')
  })

  it('цитата через deliveredFiles пути не несёт — его даёт соответствие', () => {
    // ⚠⚠ Приёмка 6. `sourceFromRef` (delivered-citations.ts) не кладёт
    // `fileSearchReference`, поэтому «писать адрес только на щелчке» оставляло бы
    // такую цитату без пути ровно там, где спецификация обещает его найти.
    const { uri, localFileId, fileName } = foundDocumentDelivery('Договоры/акт.docx')
    rememberDeliveredRef({ localFileId, uri, filename: fileName })

    expect(documentAddressOf(citation(localFileId))).toBe('Договоры/акт.docx')
  })

  it('вложение адреса не имеет — за ним идут в хранилище', () => {
    expect(documentAddressOf(citation('att-1'))).toBeNull()
  })
})

describe('регистрация в реестре цитат', () => {
  // Третий из трёх писателей соответствия. Щелчок по `[N]` уходит в просмотр, а
  // просмотр знает только `localFileId` — путь ему взять больше неоткуда.
  it('записывает адрес документа в тот же момент, когда выдаёт ему номер', () => {
    const collector = registry()

    labelSearchAnswer(hit('Договоры/акт.docx#1', 'предмет договора'), collector)

    const { localFileId } = collector.sources[0]
    expect(localFileId).toBeTruthy()
    expect(foundDocumentPath(localFileId!)).toBe('Договоры/акт.docx')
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

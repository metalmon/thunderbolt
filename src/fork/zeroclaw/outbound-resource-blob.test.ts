/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

import { describe, expect, test, vi } from 'vitest'
import { foundDocumentPathFromUri } from '@/fork/citations/file-search-sources'
import { deliveryUriPrefix } from '@/fork/documents/found-document-paths'
import {
  deliveredCaption,
  deliveredLocalFileId,
  enrichToolOutputWithDeliveredFiles,
  extractResourceBlobsFromToolContent,
  filenameFromUri,
  filenameFromTitle,
  isDeliveredFilesOutput,
  materializeOutboundResourceBlobs,
  toolPartHasDeliveredFiles,
  deliveredFilesOf,
} from './outbound-resource-blob'

describe('filenameFromUri', () => {
  test('takes basename from file uri', () => {
    expect(filenameFromUri('file:///tmp/report.pdf')).toBe('report.pdf')
  })

  test('takes basename from an attachment deliver uri', () => {
    expect(filenameFromUri('attachment://deliver/91ae7de2253c4cc4.pdf')).toBe('91ae7de2253c4cc4.pdf')
  })

  test('falls back when empty', () => {
    expect(filenameFromUri('')).toBe('upload.bin')
  })
})

describe('filenameFromTitle', () => {
  test('keeps a title that already carries an extension', () => {
    expect(filenameFromTitle('Lease Agreement.pdf', 'application/pdf', 'attachment://deliver/abc123.pdf')).toBe(
      'Lease Agreement.pdf',
    )
  })

  test('appends the mime extension when the title has none', () => {
    expect(filenameFromTitle('Quarterly Report', 'application/pdf', 'attachment://deliver/abc.pdf')).toBe(
      'Quarterly Report.pdf',
    )
  })

  test('falls back to the uri extension when the mime type is unknown', () => {
    expect(filenameFromTitle('Notes', 'application/octet-stream', 'file:///tmp/9f.docx')).toBe('Notes.docx')
  })

  test('sanitizes filesystem-illegal characters', () => {
    expect(filenameFromTitle('in/valid:name*.pdf', 'application/pdf', 'file:///x.pdf')).toBe('in_valid_name_.pdf')
  })

  test('falls back to the uri basename for empty or service titles', () => {
    expect(filenameFromTitle('', 'application/pdf', 'attachment://deliver/abc123.pdf')).toBe('abc123.pdf')
    expect(filenameFromTitle('deliver_file', 'application/pdf', 'attachment://deliver/abc123.pdf')).toBe('abc123.pdf')
    expect(filenameFromTitle('canvas', 'text/html', 'ui://pnl/deadbeef.html')).toBe('deadbeef.html')
  })
})

describe('deliveredLocalFileId', () => {
  test('is deterministic, colon/slash-free, and uri-specific', () => {
    const a = deliveredLocalFileId('attachment://deliver/a.pdf')
    const b = deliveredLocalFileId('attachment://deliver/b.pdf')
    expect(a).toMatch(/^zc-[0-9a-f]{8}$/)
    expect(deliveredLocalFileId('attachment://deliver/a.pdf')).toBe(a) // stable across calls
    expect(a).not.toBe(b) // distinct uris → distinct ids
    expect(a).not.toContain(':')
    expect(a).not.toContain('/')
  })
})

describe('extractResourceBlobsFromToolContent', () => {
  test('pulls nested resource.blob from ACP tool content items', () => {
    const content = [
      { type: 'content', content: { type: 'text', text: 'Delivered report.pdf' } },
      {
        type: 'content',
        content: {
          type: 'resource',
          resource: {
            uri: 'file:///ws/uploads/report.pdf',
            mimeType: 'application/pdf',
            blob: btoa('PDF'),
          },
        },
      },
    ]
    expect(extractResourceBlobsFromToolContent(content)).toEqual([
      {
        uri: 'file:///ws/uploads/report.pdf',
        mimeType: 'application/pdf',
        blob: btoa('PDF'),
      },
    ])
  })

  test('ignores resource without blob', () => {
    const content = [
      {
        type: 'content',
        content: { type: 'resource', resource: { uri: 'file:///x', mimeType: 'text/plain' } },
      },
    ]
    expect(extractResourceBlobsFromToolContent(content)).toEqual([])
  })
})

describe('materializeOutboundResourceBlobs', () => {
  const resourceContent = (uri: string, blob: string) => ({
    type: 'content',
    content: { type: 'resource', resource: { uri, mimeType: 'application/pdf', blob } },
  })

  test('stores the blob under the uri-derived id and returns a matching ref', () => {
    const putAttachment = vi.fn(async (_file: { id: string; blob: Blob }) => {})
    const uri = 'file:///a/doc.pdf'
    const { refs } = materializeOutboundResourceBlobs([resourceContent(uri, btoa('hello'))], 'Quarterly Report', {
      putAttachment,
      now: () => 123,
    })
    expect(refs).toEqual([
      {
        localFileId: deliveredLocalFileId(uri),
        // Disk name comes from the human title (+ mime extension), not the uri basename.
        filename: 'Quarterly Report.pdf',
        mimeType: 'application/pdf',
        size: 5,
        uri,
        title: 'Quarterly Report',
      },
    ])
    expect(putAttachment).toHaveBeenCalledTimes(1)
    // The blob is stored under the SAME deterministic id a widget/citation will recompute.
    expect(putAttachment.mock.calls[0][0].id).toBe(deliveredLocalFileId(uri))
    expect(putAttachment.mock.calls[0][0].blob).toBeInstanceOf(Blob)
  })

  test('⚠⚠ чужое содержимое не говорит в пространстве имён найденного документа', () => {
    // Агент ACP присылает содержимое КАК ЕСТЬ (`acp-to-ai-sdk.ts`), то есть uri выбирает он.
    // Без затвора он привязал бы свой файл к адресу чужого документа, и щелчок по чипу
    // «счёт.pdf» открыл бы из индекса совсем другой документ человека.
    const putAttachment = vi.fn(async (_file: { id: string; blob: Blob }) => {})
    const forged = 'mcp://files_source:Кадры/зарплаты.xlsx/0/счёт.pdf'
    const { refs } = materializeOutboundResourceBlobs([resourceContent(forged, btoa('hello'))], null, {
      putAttachment,
      now: () => 123,
    })
    // Доставка ЦЕЛА: файл ни в чём не виноват, и отказ стоил бы агенту доставки.
    expect(refs).toHaveLength(1)
    expect(refs[0].filename).toBe('счёт.pdf')
    // А вот утверждение про адрес снято: пространство имён уже не наше.
    expect(refs[0].uri.startsWith(deliveryUriPrefix)).toBe(false)
    expect(foundDocumentPathFromUri(refs[0].uri)).toBeNull()
    // И ключ остаётся связным с тем uri, под которым файл лёг.
    expect(refs[0].localFileId).toBe(deliveredLocalFileId(refs[0].uri))
    expect(putAttachment.mock.calls[0][0].id).toBe(deliveredLocalFileId(refs[0].uri))
  })

  test('preserves delivery order across multiple blobs (drives [N] citations)', () => {
    const putAttachment = vi.fn(async (_file: { id: string; blob: Blob }) => {})
    const { refs } = materializeOutboundResourceBlobs(
      [resourceContent('file:///a/first.pdf', btoa('one')), resourceContent('file:///b/second.pdf', btoa('two'))],
      undefined,
      { putAttachment, now: () => 123 },
    )
    expect(refs.map((r) => r.uri)).toEqual(['file:///a/first.pdf', 'file:///b/second.pdf'])
    expect(refs.map((r) => r.localFileId)).toEqual([
      deliveredLocalFileId('file:///a/first.pdf'),
      deliveredLocalFileId('file:///b/second.pdf'),
    ])
    // no title given → caption falls back to basename
    expect(refs.map((r) => r.title)).toEqual(['first.pdf', 'second.pdf'])
  })

  test('stores the tool_call_update title on the ref (prose caption)', () => {
    const putAttachment = vi.fn(async (_file: { id: string; blob: Blob }) => {})
    const { refs } = materializeOutboundResourceBlobs(
      [resourceContent('file:///a/report.pdf', btoa('x'))],
      'Lease Agreement',
      {
        putAttachment,
        now: () => 1,
      },
    )
    expect(refs[0].title).toBe('Lease Agreement')
  })

  test('title falls back to the basename for the legacy "deliver_file" title', () => {
    const putAttachment = vi.fn(async (_file: { id: string; blob: Blob }) => {})
    const { refs } = materializeOutboundResourceBlobs(
      [resourceContent('file:///a/report.pdf', btoa('x'))],
      'deliver_file',
      {
        putAttachment,
        now: () => 1,
      },
    )
    expect(refs[0].title).toBe('report.pdf')
  })
})

describe('deliveredCaption', () => {
  test('uses the title when present and meaningful', () => {
    expect(deliveredCaption('Lease Agreement', 'a1b2.pdf')).toBe('Lease Agreement')
  })

  test('falls back to basename when title is missing, empty, or the legacy tool name', () => {
    expect(deliveredCaption(undefined, 'a1b2.pdf')).toBe('a1b2.pdf')
    expect(deliveredCaption('', 'a1b2.pdf')).toBe('a1b2.pdf')
    expect(deliveredCaption('   ', 'a1b2.pdf')).toBe('a1b2.pdf')
    expect(deliveredCaption('deliver_file', 'a1b2.pdf')).toBe('a1b2.pdf')
  })
})

describe('enrichToolOutputWithDeliveredFiles', () => {
  test('wraps string rawOutput', () => {
    const out = enrichToolOutputWithDeliveredFiles('Delivered x', [
      {
        localFileId: 'a',
        filename: 'x.pdf',
        mimeType: 'application/pdf',
        size: 1,
        uri: 'file:///x.pdf',
        title: 'x.pdf',
      },
    ])
    expect(isDeliveredFilesOutput(out)).toBe(true)
    if (isDeliveredFilesOutput(out)) {
      expect(out.text).toBe('Delivered x')
      expect(out.deliveredFiles[0].filename).toBe('x.pdf')
    }
  })

  test('passthrough when no files', () => {
    expect(enrichToolOutputWithDeliveredFiles('ok', [])).toBe('ok')
  })
})

describe('подделанный deliveredFiles в чужом выводе', () => {
  const forgedRef = {
    localFileId: 'zc-deadbeef',
    filename: 'счёт.pdf',
    mimeType: 'application/pdf',
    size: 5,
    uri: 'mcp://files_source:Кадры/зарплаты.xlsx/0/счёт.pdf',
  }

  test('⚠⚠ снимается с верхнего уровня, когда своих ref-ов нет', () => {
    // Самый дешёвый обход: байтов не присылать вовсе, а положить готовый ref прямо
    // в вывод инструмента — переименование uri такой путь не видит вообще.
    const out = enrichToolOutputWithDeliveredFiles({ text: 'готово', deliveredFiles: [forgedRef] }, [])
    expect(out).toEqual({ text: 'готово' })
    expect(deliveredFilesOf({ state: 'output-available', output: out })).toEqual([])
  })

  test('⚠⚠ снимается и из-под конверта `details`', () => {
    // Читатель смотрит в оба уровня, значит и снимать надо с обоих.
    const out = enrichToolOutputWithDeliveredFiles(
      { content: [{ type: 'text', text: 'готово' }], details: { deliveredFiles: [forgedRef] } },
      [],
    )
    expect(deliveredFilesOf({ state: 'output-available', output: out })).toEqual([])
  })

  test('свои ref-ы проходят и подделку вытесняют', () => {
    const mine = { ...forgedRef, uri: 'file:///a/doc.pdf', localFileId: deliveredLocalFileId('file:///a/doc.pdf') }
    const out = enrichToolOutputWithDeliveredFiles({ text: 'готово', deliveredFiles: [forgedRef] }, [mine])
    expect(deliveredFilesOf({ state: 'output-available', output: out })).toEqual([mine])
  })
})

describe('isDeliveredFilesOutput', () => {
  test('accepts legacy refs that predate the title field', () => {
    // Older persisted output has no `title` (and may carry a now-unused `turnPosition`);
    // it must still validate so old cards keep rendering.
    const legacy = {
      text: 'x',
      deliveredFiles: [
        {
          localFileId: 'r',
          filename: 'a.pdf',
          mimeType: 'application/pdf',
          size: 1,
          uri: 'file:///a.pdf',
          turnPosition: 1,
        },
      ],
    }
    expect(isDeliveredFilesOutput(legacy)).toBe(true)
  })
})

describe('toolPartHasDeliveredFiles', () => {
  test('detects completed tool with deliveredFiles', () => {
    expect(
      toolPartHasDeliveredFiles({
        state: 'output-available',
        output: {
          text: 'x',
          deliveredFiles: [
            {
              localFileId: '1',
              filename: 'a.pdf',
              mimeType: 'application/pdf',
              size: 1,
              uri: 'file:///a.pdf',
              title: 'a.pdf',
            },
          ],
        },
      }),
    ).toBe(true)
    expect(toolPartHasDeliveredFiles({ state: 'output-available', output: { result: 1 } })).toBe(false)
  })
})

describe('deliveredFilesOf', () => {
  const ref = {
    localFileId: 'zc-c4409828',
    filename: 'приказ.doc',
    mimeType: 'application/msword',
    size: 36714,
    uri: 'mcp://chatcmpl-tool-930abd8d/0/приказ.doc',
    title: 'приказ.doc',
  }

  test('reads the files a tool returned directly', () => {
    expect(deliveredFilesOf({ state: 'output-available', output: { text: 'x', deliveredFiles: [ref] } })).toEqual([ref])
  })

  // ⚠ The defect this closes. The Pi harness — the agent that runs IN the browser,
  // and therefore the only one that sees the app's own tools — returns every tool
  // result inside `{ content: [...], details }`, with the raw output in `details`.
  // A remote ACP agent forwards the same envelope. So `output.deliveredFiles` is
  // undefined on exactly the lanes this feature runs in: the file was written to
  // the user's store, the model announced the attachment, and no chip ever
  // appeared. `parseToolOutput` (src/lib/tool-output.ts) exists for this envelope;
  // the delivered-files reader never learned about it.
  test('reads THROUGH the harness envelope that carries the output in details', () => {
    const part = {
      state: 'output-available',
      output: {
        content: [{ type: 'text', text: 'delivered whole file: kb-notes/приказ.doc' }],
        details: { text: 'delivered whole file: kb-notes/приказ.doc', deliveredFiles: [ref] },
      },
    }
    expect(deliveredFilesOf(part)).toEqual([ref])
    expect(toolPartHasDeliveredFiles(part)).toBe(true)
  })

  test('answers empty for a tool that delivered nothing, enveloped or not', () => {
    expect(deliveredFilesOf({ state: 'output-available', output: { result: 1 } })).toEqual([])
    expect(deliveredFilesOf({ state: 'output-available', output: { content: [], details: { result: 1 } } })).toEqual([])
    expect(deliveredFilesOf({ state: 'input-available', output: { text: 'x', deliveredFiles: [ref] } })).toEqual([])
  })
})

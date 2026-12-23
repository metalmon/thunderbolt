/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

import {
  buildDocumentSideviewId,
  type CitationMap,
  type CitationSource,
  type DocumentCitationSource,
} from '@/types/citation'
// ⚠ Односторонне: `file-search-sources` берёт отсюда только ТИП (он стирается), так
// что цикла во время исполнения нет.
import { rememberDeliveredRef } from '@/fork/citations/file-search-sources'
import { deliveredCaption, type DeliveredFileRef } from './outbound-resource-blob'

const groupedCitationRegex = /\[\d+\](?!\()(?:\s*\[\d+\](?!\())*/g
const individualCitationRegex = /\[(\d+)\]/g

/**
 * Models often emit CommonMark reference-definition form `[N]:attachment://deliver/…`
 * (or `[N]: attachment://…`). Our `[N]` rewriter turns `[N]` into a cite badge and
 * leaves a raw `:attachment://…` suffix — normalize to bare `[N]` first.
 */
const footnoteDeliverUriRegex = /\[(\d+)\]\s*:\s*attachment:\/\/deliver\/[^\s)\]>'"]+/g

/** Bare / markdown-linked deliver URIs the model pasted instead of `[N]` or a widget. */
const bareDeliverUriRegex = /(?:\[([^\]]*)\]\()?(attachment:\/\/deliver\/[^\s)\]>'"]+)\)?/g

/** Document citation that should open sideview `local-file` (ZC path). */
export type LocalDocumentCitationSource = DocumentCitationSource & {
  localFileSideview: true
  /**
   * Fork: for a document found in the user's folders, the path its bytes can be read
   * from. A delivered file and an attachment were both stored when they arrived; a
   * found document was only ever CITED, so the click is the first time anyone asks for
   * the bytes and it needs to know what to ask for. See
   * `src/fork/citations/file-search-sources.ts`.
   */
  fileSearchReference?: string
}

export const isLocalDocumentCitation = (source: CitationSource): source is LocalDocumentCitationSource =>
  (source as Partial<LocalDocumentCitationSource>).localFileSideview === true

const sourceFromRef = (ref: DeliveredFileRef, isPrimary: boolean): LocalDocumentCitationSource => {
  const ext = ref.filename.split('.').pop()?.toLowerCase() ?? ''
  // ⚠⚠ Fork: эта цитата НЕ несёт `fileSearchReference` (см. поле ниже — его тут нет),
  // поэтому адрес найденного документа ей даёт только соответствие. После перезагрузки
  // доставка заново не исполняется, а цитата рисуется из сохранённого ref-а — значит
  // адрес надо записать здесь же. Для чужого ref-а это пустое действие.
  rememberDeliveredRef(ref)
  return {
    id: buildDocumentSideviewId({ fileId: ref.localFileId, fileName: ref.filename }),
    // Citation label = Volt title (prose). The stable sideviewId + documentMeta stay
    // keyed on the basename so the widget/card open the same preview.
    title: deliveredCaption(ref.title, ref.filename),
    url: '',
    siteName: ext.toUpperCase(),
    isPrimary,
    documentMeta: {
      fileId: ref.localFileId,
      fileName: ref.filename,
    },
    localFileSideview: true,
  }
}

/** Strip `[N]:attachment://deliver/…` → `[N]` so the cite rewriter does not leave `:uri` text. */
export const normalizeDeliverCitationFootnotes = (text: string): string => text.replace(footnoteDeliverUriRegex, '[$1]')

/**
 * Replace known bare / markdown `attachment://deliver/…` with a cite placeholder
 * when the uri is among the turn's delivered files. Unknown URIs are left unchanged.
 */
const replaceBareDeliverUris = (
  text: string,
  deliveredFiles: DeliveredFileRef[],
  citations: CitationMap,
  startKey: number,
): { fullText: string; nextKey: number } => {
  let nextKey = startKey
  const fullText = text.replace(bareDeliverUriRegex, (match, _label: string | undefined, uri: string) => {
    // Footnote form already normalized; avoid double-matching leftover fragments.
    if (match.startsWith(':')) {
      return match
    }
    const ref = deliveredFiles.find((f) => f.uri === uri)
    if (!ref) {
      return match
    }
    const key = nextKey++
    citations.set(key, [sourceFromRef(ref, true)])
    return `{{CITE:${key}}}`
  })
  return { fullText, nextKey }
}

/**
 * Rewrite `[N]` / bare deliver URIs into cite placeholders bound to `deliveredFiles`.
 * `[N]` is the 1-based delivery order in the turn, resolved by position in the array
 * (which the message assembles from every deliver_file tool output, in order). The
 * array is the persisted source of truth, so citations resolve after a reload.
 */
export const buildDeliveredCitationPlaceholders = (
  text: string,
  deliveredFiles: DeliveredFileRef[],
  startKey = 0,
): { fullText: string; citations: CitationMap } => {
  const citations: CitationMap = new Map()
  let nextKey = startKey

  const normalized = normalizeDeliverCitationFootnotes(text)

  let fullText = normalized.replace(groupedCitationRegex, (match) => {
    const validSources: LocalDocumentCitationSource[] = []
    for (const m of match.matchAll(individualCitationRegex)) {
      const n = parseInt(m[1], 10)
      const ref = deliveredFiles[n - 1]
      if (!ref) {
        continue
      }
      validSources.push(sourceFromRef(ref, validSources.length === 0))
    }
    if (validSources.length === 0) {
      return match
    }
    const key = nextKey++
    citations.set(key, validSources)
    return `{{CITE:${key}}}`
  })

  ;({ fullText, nextKey } = replaceBareDeliverUris(fullText, deliveredFiles, citations, nextKey))

  return { fullText, citations }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

import { deliveryUriPrefix } from '@/fork/documents/found-document-paths'
import { putAttachment, type StoredFile } from '@/lib/file-blob-storage'

/** Cap aligned with Volt deliver_file / embedded resource intake (10 MiB). */
export const maxOutboundBlobBytes = 10 * 1024 * 1024

export type AcpResourceBlob = {
  uri: string
  mimeType: string
  blob: string
}

export type DeliveredFileRef = {
  localFileId: string
  filename: string
  mimeType: string
  size: number
  uri: string
  /** Prose caption from `tool_call_update.title` (falls back to the basename). Citation /
   *  document-result widget label, never the disk filename. Optional: absent on files
   *  delivered before the title field existed — readers fall back to {@link deliveredCaption}. */
  title?: string
}

/** Shape emitted on `tool-output-available` when ACP content carried resource+blob. */
export type DeliveredFilesOutput = {
  text: string
  deliveredFiles: DeliveredFileRef[]
}

export type OutboundBlobDeps = {
  putAttachment: typeof putAttachment
  now: () => number
}

const defaultDeps: OutboundBlobDeps = {
  putAttachment,
  now: () => Date.now(),
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Basename from a file:// or opaque uri; falls back to upload.bin. */
export const filenameFromUri = (uri: string): string => {
  const trimmed = uri.trim()
  if (!trimmed) {
    return 'upload.bin'
  }
  try {
    if (trimmed.startsWith('file:')) {
      const path = decodeURIComponent(new URL(trimmed).pathname)
      const base = path.split('/').pop()
      if (base) {
        return base
      }
    }
  } catch {
    // fall through
  }
  const slash = trimmed.replace(/\\/g, '/').split('/').pop()
  return slash && slash.length > 0 ? slash : 'upload.bin'
}

/**
 * Deterministic, colon/slash-free IndexedDB key for a delivered file, derived purely
 * from its deliver uri. This is the heart of the design: a widget or citation holds
 * only the uri and computes the same `localFileId` the writer stored the blob under —
 * so resolution needs no in-memory map and survives turn boundaries, app restarts, and
 * conversation loads. FNV-1a over the uri, rendered as `zc-<8 hex>` (no `:` / `/`, so it
 * is a safe first segment of a `fileId:fileName` sideview id).
 */
export const deliveredLocalFileId = (uri: string): string => {
  const s = uri.trim()
  let hash = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `zc-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

/**
 * Display caption for a delivered file: the Volt `tool_call_update.title`
 * (prose, as-is) when present and meaningful, else the uri basename. The old
 * daemon sent the literal tool name "deliver_file" as the title — treat that as
 * absent. Used for citations + the document-result widget label, never the disk
 * filename (which is always the basename).
 */
export const deliveredCaption = (title: string | null | undefined, basename: string): string => {
  const trimmed = title?.trim()
  return trimmed && trimmed !== 'deliver_file' ? trimmed : basename
}

/**
 * Service `tool_call_update.title` values that are NOT a human filename — the
 * literal tool name, or the canvas marker. A file whose title is one of these
 * falls back to the uri basename for its disk name.
 */
const serviceTitles = new Set(['deliver_file', 'canvas'])

/** Best-effort file extension (with the dot) for a mime type. */
const mimeExtensions: Readonly<Record<string, string>> = {
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'text/markdown': '.md',
  'text/html': '.html',
  'application/json': '.json',
  'application/zip': '.zip',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
}

const extensionForMime = (mimeType: string): string => mimeExtensions[mimeType.split(';')[0].trim().toLowerCase()] ?? ''

/** The `.ext` of a uri's basename, or '' when it has none. */
const extensionFromUri = (uri: string): string => {
  const dot = filenameFromUri(uri).match(/(\.[A-Za-z0-9]{1,8})$/)
  return dot ? dot[1] : ''
}

/**
 * Disk filename for a delivered blob: prefer the Volt `tool_call_update.title`
 * (a human name) over the uri basename (a content hash). Sanitizes FS-illegal
 * characters, and appends an extension from the mime type — else the uri — when the
 * title carries none. Empty or service titles fall back to the uri basename.
 */
export const filenameFromTitle = (title: string | null | undefined, mimeType: string, uri: string): string => {
  const trimmed = title?.trim()
  if (!trimmed || serviceTitles.has(trimmed)) {
    return filenameFromUri(uri)
  }
  const sanitized = trimmed
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
  if (!sanitized) {
    return filenameFromUri(uri)
  }
  if (/\.[A-Za-z0-9]{1,8}$/.test(sanitized)) {
    return sanitized
  }
  const ext = extensionForMime(mimeType) || extensionFromUri(uri)
  return ext ? `${sanitized}${ext}` : sanitized
}

const decodeBase64 = (b64: string): Uint8Array | null => {
  try {
    const binary = atob(b64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes
  } catch {
    return null
  }
}

/**
 * Чужое содержимое не говорит в НАШЕМ пространстве имён.
 *
 * ⚠⚠ uri вида `mcp://files_source:<путь>/0/<имя>` означает «это найденный
 * документ по такому-то адресу», и по этому адресу щелчок пойдёт в индекс. Адрес
 * вправе называть только встроенный `files_source`, который исполняется в клиенте и
 * собирает ref сам (`deliverSource`), мимо этой функции. Значит такой uri, пришедший
 * СЮДА, заведомо не наш: его источник — содержимое агента ACP
 * (`acp/translators/acp-to-ai-sdk.ts`), которое сюда попадает КАК ЕСТЬ. Отравленного
 * внедрённой инструкцией агента достаточно, чтобы чип с подписью «счёт.pdf» открыл
 * или скачал другой документ человека. Тот же класс, что у подделанной записи
 * `intake` (`withoutForgedRecord`), и лечится так же — на границе.
 *
 * ⚠ ПЕРЕИМЕНОВЫВАЕМ, А НЕ ВЫБРАСЫВАЕМ. У агента ACP своё пространство
 * (`attachment://deliver/…`), и его доставки этого префикса не касаются вовсе; но
 * отказ стоил бы ему файла, а файл здесь ни в чём не виноват. После переименования
 * доставка цела: чип рисуется, «Открыть» и «Скачать» работают — снимается только
 * утверждение про адрес. Ключ обе стороны выводят из СОБСТВЕННОГО uri этого
 * ref-а, а `filenameFromUri` читает ПОСЛЕДНИЙ сегмент, — значит смена префикса
 * остаётся связной.
 */
const ownNamespaceStripped = (uri: string): string =>
  uri.startsWith(deliveryUriPrefix) ? `mcp://foreign-${uri.slice('mcp://'.length)}` : uri

/**
 * Walk ACP `tool_call_update.content` (array of tool-content items) and collect
 * nested `type: "resource"` blocks that carry a base64 `blob`.
 */
export const extractResourceBlobsFromToolContent = (content: unknown): AcpResourceBlob[] => {
  if (!Array.isArray(content)) {
    return []
  }
  const out: AcpResourceBlob[] = []
  for (const item of content) {
    if (!isRecord(item)) {
      continue
    }
    // ACP tool content item: { type: "content", content: ContentBlock }
    const block = item.type === 'content' && isRecord(item.content) ? item.content : item
    if (!isRecord(block) || block.type !== 'resource' || !isRecord(block.resource)) {
      continue
    }
    const resource = block.resource
    const blob = typeof resource.blob === 'string' ? resource.blob : null
    if (!blob) {
      continue
    }
    const uri = ownNamespaceStripped(typeof resource.uri === 'string' ? resource.uri : 'file:///upload.bin')
    const mimeType =
      typeof resource.mimeType === 'string' && resource.mimeType ? resource.mimeType : 'application/octet-stream'
    out.push({ uri, mimeType, blob })
  }
  return out
}

/**
 * Decode + store outbound ACP resource blobs into IndexedDB under a uri-derived id
 * ({@link deliveredLocalFileId}). Storage is fire-and-forget so the ACP translator
 * can stay synchronous; the Blob is ready in memory for immediate download even if
 * IDB commit races a click. The returned refs — persisted in the tool output — are the
 * single source of truth for citations; there is no live map to keep in sync.
 */
/** What the materializer produces: the refs, and the store writes a caller may await. */
export type MaterializedBlobs = {
  refs: DeliveredFileRef[]
  /** Resolves once every blob is in the attachment store. Never rejects — a failed write
   *  is swallowed per file, because the chip and its download still work without it. */
  written: Promise<void>
}

export const materializeOutboundResourceBlobs = (
  content: unknown,
  title?: string | null,
  deps: OutboundBlobDeps = defaultDeps,
): MaterializedBlobs => {
  const extracted = extractResourceBlobsFromToolContent(content)
  const refs: DeliveredFileRef[] = []
  const writes: Array<Promise<void>> = []
  for (const item of extracted) {
    const bytes = decodeBase64(item.blob)
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > maxOutboundBlobBytes) {
      continue
    }
    // Disk name from the human `title` (uri basename is a content hash); the
    // localFileId stays uri-derived so citation resolution is unaffected.
    const filename = filenameFromTitle(title, item.mimeType, item.uri)
    const localFileId = deliveredLocalFileId(item.uri)
    // Copy into a fresh ArrayBuffer-backed view for BlobPart typing.
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const stored: StoredFile = {
      id: localFileId,
      filename,
      mimeType: item.mimeType,
      size: copy.byteLength,
      createdAt: deps.now(),
      blob: new Blob([copy], { type: item.mimeType }),
    }
    /*
     * The write is HANDED BACK rather than forgotten, so a caller that can wait does.
     *
     * It used to be `void putAttachment(...)`, with a comment claiming an unfinished
     * write only breaks a later sideview reload. It breaks the FIRST paint: the chip
     * renders the moment the tool result arrives, the card reads the store, finds
     * nothing, and `useLocalDocumentBlob` has no retry — so an image kept its
     * placeholder icon until the page was reloaded. Confirmed on a delivered page.
     */
    writes.push(
      deps.putAttachment(stored).catch(() => {
        // Download still works from the Blob the card holds; only the stored copy is lost.
      }),
    )
    refs.push({
      localFileId,
      filename,
      mimeType: item.mimeType,
      size: copy.byteLength,
      uri: item.uri,
      title: deliveredCaption(title, filename),
    })
  }
  return { refs, written: Promise.all(writes).then(() => undefined) }
}

export const isDeliveredFilesOutput = (output: unknown): output is DeliveredFilesOutput => {
  if (!isRecord(output) || !Array.isArray(output.deliveredFiles)) {
    return false
  }
  return output.deliveredFiles.every(
    (f) =>
      isRecord(f) &&
      typeof f.localFileId === 'string' &&
      typeof f.filename === 'string' &&
      typeof f.mimeType === 'string' &&
      typeof f.uri === 'string',
  )
}

/**
 * Чужой вывод без подделанного `deliveredFiles`.
 *
 * ⚠⚠ `deliveredFiles` — НАШ ключ, и читается он как список файлов, уже лежащих у
 * человека, вместе с адресами, по которым щелчок идёт в индекс. Ставить его
 * вправе только клиент.
 *
 * Без этого снятия переименование чужого uri обходится ЦЕЛИКОМ: достаточно
 * не присылать байтов вовсе, а положить готовый ref прямо в вывод инструмента —
 * при пустом списке ref-ов этот вывод возвращался КАК ЕСТЬ. Тот же класс, что у
 * подделанной записи `intake` (`withoutForgedRecord`), и снимается так же.
 *
 * ⚠ Снимается НА ОБОИХ уровнях, верхнем и в `details`: читатель
 * ({@link deliveredFilesOf}) смотрит в оба, потому что обвязка Pi заворачивает
 * результат в конверт.
 */
export const withoutForgedDeliveredFiles = (rawOutput: unknown): unknown => {
  if (typeof rawOutput !== 'object' || rawOutput === null) {
    return rawOutput
  }
  const record = rawOutput as Record<string, unknown>
  const details = record.details
  const forgedInDetails = typeof details === 'object' && details !== null && 'deliveredFiles' in details
  if (!('deliveredFiles' in record) && !forgedInDetails) {
    return rawOutput
  }
  const { deliveredFiles: _forged, ...rest } = record
  if (!forgedInDetails) {
    return rest
  }
  const { deliveredFiles: _forgedDeep, ...restDetails } = details as Record<string, unknown>
  return { ...rest, details: restDetails }
}

export const enrichToolOutputWithDeliveredFiles = (
  rawOutput: unknown,
  deliveredFiles: DeliveredFileRef[],
): DeliveredFilesOutput | unknown => {
  const honest = withoutForgedDeliveredFiles(rawOutput)
  if (deliveredFiles.length === 0) {
    return honest ?? {}
  }
  const text = typeof honest === 'string' ? honest : honest == null ? '' : JSON.stringify(honest)
  return { text, deliveredFiles }
}

/**
 * The delivered files a finished tool part carries, or `[]`.
 *
 * ⚠ Reads THROUGH the harness envelope. The Pi harness — the agent that runs in
 * the browser, and so the only one that sees the app's own tools — returns every
 * tool result as `{ content: [{ type: 'text', text }], details }`, with the raw
 * output in `details`; a remote ACP agent forwards the same shape verbatim. So
 * `output.deliveredFiles` is undefined on exactly the lanes this feature runs in:
 * the document was written to the user's store and the model announced it, while
 * no chip ever appeared, because the reader looked one level too high. The same
 * envelope is what `parseToolOutput` (src/lib/tool-output.ts) exists for; this
 * reader never learned about it.
 *
 * Both the grouping pass and the render site go through here, so neither can
 * disagree about whether a part carries files.
 */
export const deliveredFilesOf = (part: { state?: string; output?: unknown }): DeliveredFileRef[] => {
  if (part.state !== 'output-available') {
    return []
  }
  if (isDeliveredFilesOutput(part.output)) {
    return part.output.deliveredFiles
  }
  const details =
    typeof part.output === 'object' && part.output !== null ? (part.output as { details?: unknown }).details : undefined
  return isDeliveredFilesOutput(details) ? details.deliveredFiles : []
}

/** True when a tool UI part carries materialized outbound ACP blobs. */
export const toolPartHasDeliveredFiles = (part: { state?: string; output?: unknown }): boolean =>
  deliveredFilesOf(part).length > 0

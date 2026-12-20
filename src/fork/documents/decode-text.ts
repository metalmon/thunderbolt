/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

/**
 * Largest document the side panel will decode and show. The sandbox host keeps the
 * served string in a map with no eviction (`src-tauri/src/sandbox.rs`), so a corpus
 * file of a few hundred megabytes would be a denial of service against our own
 * process. Text documents this big are not documents anyone reads in a panel.
 */
export const maxPreviewBytes = 8 * 1024 * 1024

/**
 * Encoding to assume when neither a BOM, the recorded content type, nor the document
 * itself says. NOT UTF-8 on purpose: UTF-8 identifies itself (a BOM, or simply being
 * valid UTF-8, both checked before this), whereas an undeclared Russian file in this
 * perimeter is overwhelmingly cp1251 — and mis-decoding it as UTF-8 yields mojibake,
 * which reads as a product defect rather than as a missing declaration.
 */
export const fallbackEncoding = 'windows-1251'

/** `charset=...` out of a content type or a `<meta>` content attribute. */
const charsetOf = (value: string | undefined): string | undefined =>
  /charset\s*=\s*["']?\s*([\w-]+)/i.exec(value ?? '')?.[1]

/**
 * The encoding the document declares, read from the head of the file. Only the first
 * kilobytes are scanned — past that the declaration is too late for any engine to
 * honour anyway — and they are read as latin1, so the scan itself needs no encoding.
 */
const declaredInDocument = (bytes: Uint8Array): string | undefined => {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
  return (
    /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1] ??
    charsetOf(/<meta[^>]+http-equiv\s*=\s*["']?content-type["']?[^>]*>/i.exec(head)?.[0])
  )
}

/** Whether `bytes` decode as UTF-8 without a single invalid sequence. */
const isValidUtf8 = (bytes: Uint8Array): boolean => {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

/**
 * Which encoding these bytes should be read as — the whole of our policy, and the part
 * worth testing. Kept separate from the decoding itself on purpose: the decoding is the
 * platform's (`TextDecoder` carries the full Encoding Standard in every browser engine),
 * while this ordering is a judgement of ours about the documents in this perimeter.
 *
 * ⚠ The split is also what makes the policy testable at all: Bun's `TextDecoder` knows
 * `gbk` and `shift_jis` but NOT one single-byte Cyrillic encoding (`windows-1251`,
 * `koi8-r`, `iso-8859-5` all throw), so a test that decoded cp1251 end to end could
 * never run here — only assert the label we chose.
 *
 * Order: a BOM outranks every declaration, including a contradicting one, because it is
 * the encoding stated by the bytes themselves; then what the file or its recorded type
 * declares; then UTF-8 if the bytes are valid UTF-8; then {@link fallbackEncoding}.
 */
export const resolveEncoding = (bytes: Uint8Array, declaredType?: string): string => {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return 'utf-8'
  }
  return charsetOf(declaredType) ?? declaredInDocument(bytes) ?? (isValidUtf8(bytes) ? 'utf-8' : fallbackEncoding)
}

/**
 * Read a text document's bytes as text, honouring the encoding it declares.
 *
 * Needed because the sandbox serves everything as `charset=utf-8`
 * (`src-tauri/src/sandbox.rs`, `public/sandbox-sw.js`) and that response header
 * overrides the document's own `<meta charset>` — so a cp1251 page handed through
 * verbatim renders as mojibake. Decoding here and passing on a JS string moves the
 * decision to where the bytes still carry their evidence.
 *
 * @param bytes The file's bytes.
 * @param declaredType The content type recorded for the file, if any.
 * @throws If the file is larger than {@link maxPreviewBytes}.
 */
export const decodeDocumentText = (bytes: ArrayBuffer, declaredType?: string): string => {
  if (bytes.byteLength > maxPreviewBytes) {
    throw new Error(`Document is too large to preview (${bytes.byteLength} bytes, limit ${maxPreviewBytes})`)
  }
  const view = new Uint8Array(bytes)
  const encoding = resolveEncoding(view, declaredType)
  // A label the engine does not know (`x-mac-cyrillic`, a typo in the document) must not
  // lose the document: show it as UTF-8 rather than throwing out of the viewer.
  try {
    return new TextDecoder(encoding).decode(view)
  } catch {
    return new TextDecoder('utf-8').decode(view)
  }
}

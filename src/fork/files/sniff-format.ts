/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { docxMime, pptxMime, xlsxMime } from '@/files/transformers'
import { partChecksums } from '@/files/unzip-within-limits'

/** Rich Text Format. We have no reader for it; naming it is what stops a refusal reading as a broken docx. */
export const rtfMime = 'application/rtf'

/**
 * The extensions whose format we are willing to second-guess.
 *
 * ⚠ Narrow on purpose, and the narrowness is glossa's, not ours: only the three
 * legacy extensions are overridden (`src/extract/office.rs`). A mislabelled
 * MODERN extension has not been seen, so a reroute for one would be a rule
 * nobody measured — and `xlsb` is a real format of its own, not a stale name.
 */
const secondGuessed: ReadonlyMap<string, true> = new Map([
  ['doc', true],
  ['xls', true],
  ['ppt', true],
])

/** The OOXML part that names a package's format, and the type it means. */
const formatPart: ReadonlyMap<string, string> = new Map([
  ['word/document.xml', docxMime],
  ['xl/workbook.xml', xlsxMime],
  ['ppt/presentation.xml', pptxMime],
])

const extensionOf = (filename: string) => (filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : '')

/** `PK\x03\x04`. Checked before paying for a directory walk, and it leaves every non-zip file untouched. */
const looksLikeZip = (bytes: Uint8Array) =>
  bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04

/**
 * RTF's signature, as glossa reads it (`src/extract/rtf.rs`): `{\rtf` within the
 * first 512 bytes, after any BOM or leading whitespace a producer wrote.
 */
const looksLikeRtf = (bytes: Uint8Array) => {
  const head = bytes.subarray(0, 512)
  let at = 0
  while (at < head.length && (head[at] === 0xef || head[at] === 0xbb || head[at] === 0xbf || head[at] <= 0x20)) {
    at += 1
  }
  const signature = [0x7b, 0x5c, 0x72, 0x74, 0x66] // {\rtf
  return signature.every((byte, index) => head[at + index] === byte)
}

/**
 * The format a package declares about itself, from the part names every OOXML
 * document carries. `undefined` for a zip of some other kind — this guesses
 * nothing.
 *
 * Read through `partChecksums`, which walks the zip's central directory and
 * inflates NOTHING. ⚠ That directory sits at the END of the file, so a sniffer
 * that reads "the first few bytes" cannot answer this at all — the whole blob is
 * needed, and the existing reader is already bounded against a zip bomb.
 */
const ooxmlFormat = (bytes: Uint8Array): string | undefined => {
  let names: Iterable<string>
  try {
    names = partChecksums(bytes).keys()
  } catch {
    // Damaged, truncated, or not really a zip. Nothing to say about it.
    return undefined
  }
  const present = new Set(names)
  // The content-type part is required, so a hand-built archive that merely holds
  // a file at one of those paths is not read as a Word document.
  if (!present.has('[Content_Types].xml')) {
    return undefined
  }
  for (const [part, mime] of formatPart) {
    if (present.has(part)) {
      return mime
    }
  }
  return undefined
}

/**
 * The MIME type the BYTES say, when the extension is one that lies often enough
 * to be worth checking — otherwise `undefined`, and the caller keeps what it had.
 *
 * Why this exists, in glossa's own measurement (`src/extract/office.rs`): "a
 * real corpus of 221 files: a document-management system exported modern Word
 * documents under the old `.doc` extension, and all 114 of them were lost — 52%
 * of the corpus, silently absent from the index". Our client lost them a
 * different way: the type decides whether a file is accepted at all, which
 * transformer reads it, and how it is previewed, and all three read the
 * extension.
 *
 * @param filename Name as the person's disk spells it.
 * @param bytes The whole file. Not a prefix — see {@link ooxmlFormat}.
 */
export const sniffFormatMime = (filename: string, bytes: Uint8Array): string | undefined => {
  const extension = extensionOf(filename)
  if (looksLikeZip(bytes)) {
    return secondGuessed.has(extension) ? ooxmlFormat(bytes) : undefined
  }
  // RTF under any name but its own. glossa treats this as a fallback after its
  // reader declines; we have no RTF reader to decline, so for us it is a label —
  // one that makes the refusal name the format instead of looking like a broken
  // docx.
  return extension !== 'rtf' && looksLikeRtf(bytes) ? rtfMime : undefined
}

/**
 * The same answer for a file the person just attached.
 *
 * ⚠ Reads the file ONLY when its extension is one of the three worth checking.
 * The OOXML answer needs the whole blob (the zip directory is at the end), so
 * sniffing everything would mean reading every attachment into memory to learn
 * nothing about almost all of them. RTF is checked inside the same three for the
 * same reason — a `.doc` holding RTF is the shape that actually occurs.
 *
 * @param file As the composer prepared it.
 */
export const sniffFileFormat = async (file: File): Promise<string | undefined> => {
  if (!secondGuessed.has(extensionOf(file.name))) {
    return undefined
  }
  try {
    return sniffFormatMime(file.name, new Uint8Array(await file.arrayBuffer()))
  } catch {
    // An unreadable blob is the storage layer's problem to report, not ours to
    // turn into a wrong type.
    return undefined
  }
}

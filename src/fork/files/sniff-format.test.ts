/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import { zipSync, strToU8 } from 'fflate'
import { docxMime, pptxMime, xlsxMime } from '@/files/transformers'
import { rtfMime, sniffFormatMime } from './sniff-format'

/** An OOXML package, as a document-management export writes one. */
const ooxml = (part: string, contentTypes = true) =>
  zipSync({
    ...(contentTypes ? { '[Content_Types].xml': strToU8('<Types/>') } : {}),
    [part]: strToU8('<document/>'),
  })

const bytes = (text: string) => strToU8(text)

describe('sniffFormatMime', () => {
  /*
   * ⚠ The case this exists for, in glossa's own words (src/extract/office.rs):
   * "measured on a real corpus of 221 files: a document-management system
   * exported modern Word documents under the old `.doc` extension, and all 114
   * of them were lost — 52% of the corpus, silently absent from the index".
   */
  it('reads a .doc that is really a Word package as docx', () => {
    expect(sniffFormatMime('Вн_РКФ_записка.doc', ooxml('word/document.xml'))).toBe(docxMime)
  })

  it('reads a legacy .xls and .ppt the same way', () => {
    expect(sniffFormatMime('смета.xls', ooxml('xl/workbook.xml'))).toBe(xlsxMime)
    expect(sniffFormatMime('доклад.ppt', ooxml('ppt/presentation.xml'))).toBe(pptxMime)
  })

  /*
   * The content-type part is what separates a real OOXML package from an archive
   * that merely happens to hold a file at that path. glossa requires it; so do we.
   */
  it('refuses a zip that only looks like one', () => {
    expect(sniffFormatMime('подделка.doc', ooxml('word/document.xml', false))).toBeUndefined()
  })

  /*
   * ⚠ Narrow on purpose, exactly as glossa is: only the three legacy extensions
   * are second-guessed. A mislabelled MODERN extension has not been seen, and a
   * reroute for one invented here would be a rule nobody measured.
   */
  it('leaves a modern extension alone, whatever the bytes say', () => {
    expect(sniffFormatMime('записка.docx', ooxml('xl/workbook.xml'))).toBeUndefined()
    expect(sniffFormatMime('книга.xlsb', ooxml('word/document.xml'))).toBeUndefined()
  })

  it('names RTF hiding under a Word extension', () => {
    expect(sniffFormatMime('записка.doc', bytes('{\\rtf1\\ansi текст}'))).toBe(rtfMime)
  })

  /** A producer may write a BOM or whitespace before the opening brace. */
  it('finds the RTF signature behind a BOM and whitespace', () => {
    expect(sniffFormatMime('записка.doc', bytes('﻿\r\n  {\\rtf1 текст}'))).toBe(rtfMime)
  })

  it('says nothing about a file whose extension already tells the truth', () => {
    expect(sniffFormatMime('записка.rtf', bytes('{\\rtf1 текст}'))).toBeUndefined()
    expect(sniffFormatMime('записка.docx', ooxml('word/document.xml'))).toBeUndefined()
  })

  /** A real OLE2 `.doc`: neither a zip nor RTF. Nothing to say, and nothing broken. */
  it('says nothing about a genuine legacy document', () => {
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0])
    expect(sniffFormatMime('старая.doc', ole2)).toBeUndefined()
  })

  it('does not throw on a truncated or empty file', () => {
    expect(sniffFormatMime('пусто.doc', new Uint8Array())).toBeUndefined()
    expect(sniffFormatMime('обрезан.doc', bytes('PK и больше ничего'))).toBeUndefined()
  })
})

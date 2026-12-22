/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'

import { localTextPreviewFor } from './local-text-preview'

describe('localTextPreviewFor', () => {
  it('claims markdown and html', () => {
    for (const name of ['записка.md', 'отчёт.html', 'page.HTM', 'README.MD', 'a.b.c.html']) {
      expect(localTextPreviewFor(name)).not.toBeNull()
    }
  })

  it('leaves every other file to the viewer that had it', () => {
    for (const name of ['смета.pdf', 'письмо.docx', 'book.xlsx', 'снимок.png']) {
      expect(localTextPreviewFor(name)).toBeNull()
    }
  })

  // ⚠ These used to open as a BROKEN PDF: the fallback hands anything unsupported to
  // the PDF viewer. Tolerable while such a file arrived only as an attachment someone
  // chose; not once a citation on a found document opens the preview, because `.txt` and
  // `.json` are ordinary contents of the folders people open for search.
  it('claims plain text, which the PDF fallback used to break', () => {
    for (const name of ['notes.txt', 'data.json', 'app.LOG', 'выгрузка.csv', 'config.yml']) {
      expect(localTextPreviewFor(name)).not.toBeNull()
    }
  })

  it('and renders it as text, not as markdown', () => {
    expect(localTextPreviewFor('a.txt')).not.toBe(localTextPreviewFor('a.md'))
  })

  // ⚠ The extension is the LAST one, not a substring: `а.html.exe` is an executable that
  // merely mentions html, and `htmlом` is a word. Matching by inclusion would claim both.
  it('reads the last extension, not any occurrence of the word', () => {
    for (const name of ['а.html.exe', 'htmlом', 'mdfile', 'html', 'report.md.bak', '.md']) {
      expect(localTextPreviewFor(name)).toBeNull()
    }
  })

  it('gives markdown and html different viewers', () => {
    expect(localTextPreviewFor('a.md')).not.toBe(localTextPreviewFor('a.html'))
  })
})

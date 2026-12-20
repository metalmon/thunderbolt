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
    for (const name of ['смета.pdf', 'письмо.docx', 'book.xlsx', 'notes.txt', 'data.json']) {
      expect(localTextPreviewFor(name)).toBeNull()
    }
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

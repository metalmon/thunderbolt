/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'

import { stripSelfNavigation } from './foreign-html'

describe('stripSelfNavigation', () => {
  it('removes a meta refresh that would navigate out', () => {
    const out = stripSelfNavigation('<html><head><meta http-equiv="refresh" content="0;url=https://evil.test/"></head><body>hi</body></html>')
    expect(out).not.toContain('refresh')
    expect(out).not.toContain('evil.test')
    expect(out).toContain('hi')
  })

  // Case, quoting and spacing are attribute syntax, not content — a parser sees through
  // all of it, which is the whole reason this is not a regular expression.
  it('is not fooled by case, quotes or spacing', () => {
    const variants = [
      `<meta HTTP-EQUIV='Refresh' content='5'>`,
      `<META http-equiv = "REFRESH" CONTENT="0; URL=https://evil.test">`,
      `<meta\n  http-equiv="refresh"\n  content="1">`,
    ]
    for (const variant of variants) {
      expect(stripSelfNavigation(`<html><head>${variant}</head><body>hi</body></html>`).toLowerCase()).not.toContain(
        'refresh',
      )
    }
  })

  it('leaves every other meta alone', () => {
    const out = stripSelfNavigation(
      '<html><head><meta charset="windows-1251"><meta name="author" content="x"><meta http-equiv="content-type" content="text/html"></head><body>hi</body></html>',
    )
    expect(out.toLowerCase()).toContain('charset')
    expect(out).toContain('author')
    expect(out.toLowerCase()).toContain('content-type')
  })

  it('leaves a document with nothing to strip materially intact', () => {
    const out = stripSelfNavigation('<html><head><title>T</title></head><body><h1>Заголовок</h1><p>Текст</p></body></html>')
    expect(out).toContain('<title>T</title>')
    expect(out).toContain('<h1>Заголовок</h1>')
    expect(out).toContain('<p>Текст</p>')
  })

  // Re-serialising from `documentElement.outerHTML` silently drops the doctype, and a
  // page without one renders in quirks mode — a layout change the user would read as us
  // breaking their document. Pin it: the doctype survives the round trip.
  it('keeps the doctype, so the page does not fall into quirks mode', () => {
    const out = stripSelfNavigation('<!DOCTYPE html><html><head></head><body>hi</body></html>')
    expect(out.toLowerCase()).toContain('<!doctype html>')
  })

  it('does not invent a doctype for a document that had none', () => {
    expect(stripSelfNavigation('<html><body>hi</body></html>').toLowerCase()).not.toContain('<!doctype')
  })

  it('keeps scripts — a foreign page renders as a page', () => {
    const out = stripSelfNavigation('<html><body><script>window.x = 1</script></body></html>')
    expect(out).toContain('window.x = 1')
  })

  it('survives a fragment with no html element at all', () => {
    expect(stripSelfNavigation('<p>bare</p>')).toContain('bare')
  })
})

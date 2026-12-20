/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'

import { decodeDocumentText, fallbackEncoding, maxPreviewBytes, resolveEncoding } from './decode-text'

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)

/** Encode Cyrillic as cp1251: U+0410..U+044F map onto 0xC0..0xFF, so the offset is exact. */
const cp1251 = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    out[i] = code >= 0x410 && code <= 0x44f ? code - 0x410 + 0xc0 : code === 0x451 ? 0xb8 : code
  }
  return out
}

const withBom = (bytes: Uint8Array): Uint8Array => {
  const out = new Uint8Array(bytes.length + 3)
  out.set([0xef, 0xbb, 0xbf])
  out.set(bytes, 3)
  return out
}

const buffer = (bytes: Uint8Array): ArrayBuffer => {
  const out = new ArrayBuffer(bytes.length)
  new Uint8Array(out).set(bytes)
  return out
}

// The policy — which encoding these bytes get read as — is ours, and this is where it is
// pinned. The decoding itself belongs to the platform and is covered only by the UTF-8
// cases below: Bun's `TextDecoder` cannot decode a single-byte Cyrillic encoding at all
// (see the note on `resolveEncoding`), so asserting on cp1251 output would be asserting
// on something this runtime never performs.
describe('resolveEncoding', () => {
  it('reads UTF-8 that declares nothing but is valid UTF-8', () => {
    expect(resolveEncoding(utf8('<p>Привет</p>'))).toBe('utf-8')
  })

  it('trusts a BOM over everything, including a contradicting declaration', () => {
    expect(resolveEncoding(withBom(utf8('Привет')), 'text/html; charset=windows-1251')).toBe('utf-8')
  })

  it('takes the charset the document declares', () => {
    const html = cp1251('<html><head><meta charset="windows-1251"></head><body>Привет</body></html>')
    expect(resolveEncoding(html)).toBe('windows-1251')
  })

  it('takes it from an http-equiv declaration too', () => {
    const html = cp1251(
      "<html><head><meta HTTP-EQUIV='Content-Type' content='text/html;  charset=koi8-r'></head><body>Привет</body></html>",
    )
    expect(resolveEncoding(html)).toBe('koi8-r')
  })

  it('prefers the recorded content type over the document', () => {
    const html = cp1251('<html><head><meta charset="windows-1251"></head><body>Привет</body></html>')
    expect(resolveEncoding(html, 'text/html; charset=koi8-r')).toBe('koi8-r')
  })

  // The whole reason the fallback is not UTF-8: in this perimeter an undeclared Russian
  // file is overwhelmingly cp1251, and these bytes are not valid UTF-8.
  it('falls back to cp1251 for undeclared bytes that are not valid UTF-8', () => {
    // Asserted as a literal, not against the exported constant: the VALUE is the policy,
    // and comparing with the constant would pass whatever the constant said.
    expect(resolveEncoding(cp1251('Привет'))).toBe('windows-1251')
    expect(fallbackEncoding).toBe('windows-1251')
  })

  it('ignores a declaration that arrives past the scanned head', () => {
    const late = utf8(`<!--${'x'.repeat(5000)}--><meta charset="koi8-r">`)
    expect(resolveEncoding(late)).toBe('utf-8')
  })

  it('calls empty input UTF-8 rather than guessing', () => {
    expect(resolveEncoding(new Uint8Array(0))).toBe('utf-8')
  })
})

describe('decodeDocumentText', () => {
  it('reads UTF-8 without a BOM', () => {
    expect(decodeDocumentText(buffer(utf8('<p>Привет</p>')))).toBe('<p>Привет</p>')
  })

  it('reads UTF-8 with a BOM and drops the BOM itself', () => {
    const text = decodeDocumentText(buffer(withBom(utf8('<p>Привет</p>'))))
    expect(text).toBe('<p>Привет</p>')
    expect(text.charCodeAt(0)).not.toBe(0xfeff)
  })

  it('returns an empty string for empty input', () => {
    expect(decodeDocumentText(new ArrayBuffer(0))).toBe('')
  })

  // A label this engine does not know must not throw the viewer out — the document is
  // still readable, just possibly mis-rendered, and that beats an error screen.
  it('still returns text when the declared label is unknown to the engine', () => {
    expect(decodeDocumentText(buffer(utf8('Привет')), 'text/html; charset=x-made-up')).toBe('Привет')
  })

  it('refuses a file past the cap instead of decoding it', () => {
    expect(() => decodeDocumentText(new ArrayBuffer(maxPreviewBytes + 1))).toThrow(/too large/)
  })

  it('accepts a file exactly at the cap', () => {
    expect(() => decodeDocumentText(new ArrayBuffer(maxPreviewBytes))).not.toThrow()
  })
})

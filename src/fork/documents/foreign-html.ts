/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

/**
 * Remove `<meta http-equiv="refresh">` from a document the user opened from disk.
 *
 * Self-navigation is the one navigation the artifact sandbox does not already close:
 * the CSP carries no navigation directive, the frame has no `allow-top-navigation`,
 * but a frame may navigate ITSELF, and `frame-src … https:` lets that leave. For an
 * agent-authored artifact that surface has always been there and is accounted for;
 * for a file out of the corpus it is new, and what holds it today is only that this
 * perimeter has no way out — which is not us holding it.
 *
 * ⚠ Parsed, never pattern-matched. A regular expression over HTML is the same class of
 * mistake as two different parsers for one format, which the file search in this fork
 * has already paid for twice: attribute case, quoting and line breaks are syntax the
 * parser sees through and a pattern does not.
 *
 * Applies to FILES only. An artifact goes through `wrapArtifactHtml` and never reaches
 * here.
 */
export const stripSelfNavigation = (html: string): string => {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const meta of Array.from(doc.querySelectorAll('meta[http-equiv]'))) {
    if (meta.getAttribute('http-equiv')?.trim().toLowerCase() === 'refresh') {
      meta.remove()
    }
  }
  // `documentElement.outerHTML` drops the doctype, and a page without one renders in
  // quirks mode — a layout change the user would read as us breaking their document.
  // Re-emit the one the parser found, and invent none where there was none.
  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : ''
  return `${doctype}${doc.documentElement.outerHTML}`
}

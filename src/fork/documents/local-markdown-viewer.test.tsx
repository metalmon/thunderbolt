/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import '@/testing-library'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { ForeignMarkdownPreview } from './local-markdown-viewer'

const markdownBlob = (text: string) => new Blob([text], { type: 'text/markdown' })

describe('ForeignMarkdownPreview', () => {
  it('renders the document', async () => {
    render(<ForeignMarkdownPreview blob={markdownBlob('# Заголовок\n\n- один\n- два\n')} id="f1" fileName="записка.md" />)
    await waitFor(() => expect(screen.getByText('Заголовок')).toBeTruthy())
    expect(screen.getByText('один')).toBeTruthy()
  })

  // ⚠⚠ The load-bearing one. A remote image in untrusted markdown is a beacon: opening
  // the document would announce the reader to a third-party server. What prevents it is
  // NOT the markdown library but `markdownImageComponents`, which `MemoizedMarkdown`
  // merges in — so this assertion is really "we went through the chat's component set,
  // not a bare ReactMarkdown".
  it('does not request a remote image, it shows the alt text instead', async () => {
    const { container } = render(
      <ForeignMarkdownPreview blob={markdownBlob('![подпись](https://example.invalid/p.gif)')} id="f2" fileName="записка.md" />,
    )
    await waitFor(() => expect(screen.getByText('подпись')).toBeTruthy())
    expect(container.querySelectorAll('img').length).toBe(0)
  })

  it('escapes raw html rather than rendering it', async () => {
    const { container } = render(
      <ForeignMarkdownPreview blob={markdownBlob('<div data-raw="1">injected</div>')} id="f3" fileName="записка.md" />,
    )
    await waitFor(() => expect(container.textContent).toContain('injected'))
    expect(container.querySelector('[data-raw]')).toBeNull()
  })
})

/** Every `.ts`/`.tsx` under `src/`, so the invariant below cannot be dodged by a new file. */
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      return sourceFiles(path)
    }
    return /\.tsx?$/.test(entry) ? [path] : []
  })

// `rehype-raw` makes the markdown renderer emit raw HTML as real markup instead of
// escaping it. In the chat that would be agent output; here it would be a file from the
// corpus, rendered in the APP's own origin — not in the artifact sandbox. The temptation
// is real ("so that attributes work"), so the invariant is pinned rather than commented.
/** An actual import or usage, not a prose mention — the comments above say the name. */
const usesRehypeRaw = (source: string): boolean => /from\s+['"]rehype-raw['"]|rehypeRaw/.test(source)

describe('markdown rendering invariant', () => {
  // Proves the detector is alive: without this, a typo in the pattern would make the
  // invariant below pass forever on an empty match set.
  it('detects an import when there is one', () => {
    expect(usesRehypeRaw("import rehypeRaw from 'rehype-raw'")).toBe(true)
    expect(usesRehypeRaw('a comment naming rehype-raw in prose')).toBe(false)
  })

  it('never pulls in rehype-raw anywhere in src/', () => {
    const offenders = sourceFiles(join(import.meta.dir, '..', '..')).filter((path) =>
      usesRehypeRaw(readFileSync(path, 'utf8')),
    )
    expect(offenders.filter((path) => !path.endsWith('local-markdown-viewer.test.tsx'))).toEqual([])
  })
})

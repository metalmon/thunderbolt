/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

/**
 * The seam that keeps a transcript artifact able to talk back.
 *
 * ⚠⚠ Why a source invariant and not a render test. The defect this pins was invisible
 * to every other gate we have: types were clean, 184 unit tests were green, the build
 * shipped, and the page was dead on arrival — `inline-artifact-card.tsx` mounted the
 * frame without `onBridgeMessage`, so the bridge SCRIPT went into the page (giving it a
 * complete-looking `window.mcpApp`) while nothing on this side listened. `sendPrompt`
 * returned undefined and did nothing; `callTool` hung forever and could not even reject.
 * Nothing failed anywhere, including the bridge's own boot-log trace, which the message
 * never reached.
 *
 * What this file proves and what it does not. It reads the WIRING — that the card asks
 * the fork hook for bridge props and spreads them onto the frame — because that single
 * missing prop was the whole defect. It proves nothing about behaviour; the hook's own
 * binding is covered by a real test in `canvas-action-channel.test.ts`.
 *
 * ⚠ An earlier version of this comment claimed the card could not be mounted under
 * `bun test` at all. That was simply wrong — `artifact-message-part.test.tsx` mounts it
 * today with `@/artifacts/sandbox-host` mocked and a stub IntersectionObserver. The
 * claim was written to justify the cheap check rather than to describe the repository,
 * which is how a comment becomes a lie that outlives its author's attention.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// ⚠⚠ Resolved against THIS file, never the working directory. The `src/` leg runs as
// `bun test --cwd=src`, so a repo-root-relative path reads `<repo>/src/src/...` and throws
// ENOENT at import — the whole file red in the gate, green when run by hand from the root.
// Caught by review after exactly that: the failing run had been proved from the root.
const read = (name: string) => readFileSync(resolve(import.meta.dirname, '../../components/chat/', name), 'utf8')
const card = read('inline-artifact-card.tsx')
const renderHtmlTool = readFileSync(resolve(import.meta.dirname, '../../artifacts/render-html-tool.ts'), 'utf8')
const part = read('artifact-message-part.tsx')

/** The frame element as the card writes it, whatever else is in the file. */
const frameElement = (source: string): string => {
  const open = source.indexOf('<SandboxedHtmlFrame')
  expect(open).toBeGreaterThan(-1)
  return source.slice(open, source.indexOf('/>', open) + 2)
}

describe('a transcript artifact reaches the canvas host', () => {
  it('asks the fork hook for its bridge props, keyed on the artifact id', () => {
    expect(card).toContain("import { useInlineCanvasBridge } from '@/fork/zeroclaw/canvas-action-channel'")
    expect(card).toContain('useInlineCanvasBridge(artifactId ?? ')
  })

  it('spreads those props onto the sandboxed frame', () => {
    expect(frameElement(card)).toContain('{...canvasBridge}')
  })

  it('fails when the spread is dropped — the check is alive, not decorative', () => {
    const withoutSpread = card.replace('{...canvasBridge}', '')
    expect(frameElement(withoutSpread)).not.toContain('{...canvasBridge}')
  })

  it('is handed the artifact id by the message part that owns it', () => {
    expect(part).toContain('artifactId={artifactId}')
    // The id IS the tool-call id: `resolveActiveCanvasRef` matches a render_html part on
    // `part.toolCallId`, so any other value resolves to no canvas and rejects every call.
    expect(part).toContain('const artifactId = part.toolCallId')
  })
})

describe('the model is told the page can talk back', () => {
  // ⚠⚠ The tool description is what the model reads BEFORE any skill, and it used to
  // say only that the page runs offline with fetch and XHR blocked. That is true about
  // the NETWORK and silent about the bridge, and the conclusion a model draws from it
  // is the one it actually drew in the field: "the artifact cannot send data back to
  // me, it is a sandbox with no network". A channel nothing mentions is a channel
  // nobody uses, so the description names both calls.
  it('names sendPrompt and callTool in the html parameter description', () => {
    expect(renderHtmlTool).toContain('window.mcpApp.sendPrompt(text)')
    expect(renderHtmlTool).toContain('window.mcpApp.callTool(name, args)')
  })

  // The same paragraph still has to tell the truth about the network, or a model goes
  // looking for a CDN.
  it('still says the page has no network access', () => {
    expect(renderHtmlTool).toContain('no network access')
  })
})

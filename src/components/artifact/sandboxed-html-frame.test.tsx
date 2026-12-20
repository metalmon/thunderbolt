/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import '@/testing-library'
import * as realThemeTokens from '@/artifacts/theme-tokens'
import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, mock } from 'bun:test'

/** Flush the mocked host promise + the resulting React re-render (no fake timers —
 *  this project's testing-library config disables waitFor's timer path). */
const settle = () => act(async () => await Promise.resolve())

// The frame now serves its content from the sandboxed-content host (own-CSP origin)
// instead of `srcdoc`. Mock the host to capture what gets served and hand back a URL.
let lastRegistered: { html: string; csp: string } | null = null
mock.module('@/artifacts/sandbox-host', () => ({
  registerSandboxContent: (content: { html: string; csp: string }) => {
    lastRegistered = content
    return Promise.resolve({ url: 'sandbox://localhost/test-id', revoke: () => {} })
  },
}))

// Spy on the one DOM-touching seam the theme-injection observer calls, so the "only
// react when the resolved theme class actually changed" guard is verifiable directly —
// asserting on `registerSandboxContent` call counts alone can't distinguish "guard
// skipped the recompute" from "recompute ran but produced the identical string", since
// an unrelated class mutation (e.g. adding a scroll-lock class) leaves the resolved
// light/dark/paper class, and therefore the recomputed style, unchanged either way.
//
// Capture the real implementation into a plain variable BEFORE calling `mock.module`:
// `realThemeTokens.snapshotThemeTokens` is a live ES-module binding, so referencing it
// *inside* the mock factory (instead of copying it out first) would resolve to the
// mock's own replacement at call time and recurse into itself infinitely.
const realSnapshotThemeTokens = realThemeTokens.snapshotThemeTokens
let snapshotThemeTokensCallCount = 0
mock.module('@/artifacts/theme-tokens', () => ({
  ...realThemeTokens,
  snapshotThemeTokens: () => {
    snapshotThemeTokensCallCount += 1
    return realSnapshotThemeTokens()
  },
}))

import { SandboxedHtmlFrame } from './sandboxed-html-frame'

afterEach(() => {
  lastRegistered = null
  snapshotThemeTokensCallCount = 0
})

describe('SandboxedHtmlFrame', () => {
  it('serves the html + harness from the sandbox host and frames it script-sandboxed', async () => {
    const { container } = render(<SandboxedHtmlFrame html="<h1>Chart</h1>" title="My chart" />)
    await settle()
    const iframe = container.querySelector('iframe')!
    // Web build (isTauri() is false under test): NO `sandbox` attribute, so the
    // service worker intercepts the navigation; the opaque origin comes from the
    // CSP `sandbox allow-scripts` directive in the served header instead.
    expect(iframe.getAttribute('sandbox')).toBeNull()
    expect(iframe.getAttribute('title')).toBe('My chart')
    // Loaded from the host URL, not srcdoc (which would inherit the app CSP).
    expect(iframe.getAttribute('src')).toBe('sandbox://localhost/test-id')
    expect(iframe.getAttribute('srcdoc')).toBeNull()
    // What we served carries the agent html plus the error/ready harness.
    expect(lastRegistered?.html).toContain('<h1>Chart</h1>')
    expect(lastRegistered?.html).toContain('postMessage')
    expect(lastRegistered?.csp).toContain("default-src 'none'")
    // Isolation invariant (web): the served CSP always carries the sandbox directive,
    // so artifact HTML can never be served unsandboxed even without the attribute.
    expect(lastRegistered?.csp).toContain('sandbox allow-scripts')
  })

  it('never grants same-origin access to the sandboxed content', async () => {
    const { container } = render(<SandboxedHtmlFrame html="<p>x</p>" title="t" />)
    await settle()
    // Web: isolation is the CSP `sandbox` directive, never `allow-same-origin`.
    expect(container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull()
    expect(lastRegistered?.csp).toContain('sandbox')
    expect(lastRegistered?.csp).not.toContain('allow-same-origin')
  })

  it('served CSP blocks the Tauri IPC channel (security invariant — do NOT loosen)', async () => {
    // On desktop the sandbox frame is Tauri-Local-classified and receives the full
    // IPC surface (see src-tauri/src/sandbox.rs). The ONLY reason the artifact can't
    // invoke commands is that `default-src 'none'` (no connect-src) blocks the fetch
    // IPC transport to http://ipc.localhost. This is load-bearing security, not just
    // offline behaviour — a connect-src that reached ipc.localhost would open a
    // sandbox escape. Guard it here.
    render(<SandboxedHtmlFrame html="<p>x</p>" title="t" />)
    await settle()
    const csp = lastRegistered?.csp ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).not.toContain('connect-src')
  })

  it('serves the offline CSP but no harness when scripts are disabled (streaming preview)', async () => {
    const { container } = render(<SandboxedHtmlFrame html="<p>partial</p>" title="t" allowScripts={false} />)
    await settle()
    // Preview (web): no attribute; CSP is a bare `sandbox` (no allow-scripts).
    expect(container.querySelector('iframe')?.getAttribute('sandbox')).toBeNull()
    expect(lastRegistered?.csp).toContain('sandbox;')
    expect(lastRegistered?.csp).not.toContain('allow-scripts')
    expect(lastRegistered?.html).toContain('<p>partial</p>')
    expect(lastRegistered?.html).toContain('Content-Security-Policy') // preview is still offline
    expect(lastRegistered?.html).not.toContain('postMessage') // but no harness — scripts are off
  })

  // `harness` exists so a FOREIGN document (a local .html the user opened — see
  // src/fork/documents) can run its own scripts without being handed the harness or
  // the canvas bridge. Before it, the wrapper choice rode `allowScripts`, so "no
  // bridge" could only be bought with "no scripts" — strictly stricter than upstream
  // for no security gain, since the frame already runs agent scripts.
  it('keeps the harness by default, so artifacts are untouched', async () => {
    render(<SandboxedHtmlFrame html="<h1>Chart</h1>" title="t" />)
    await settle()
    expect(lastRegistered?.html).toContain('postMessage')
  })

  it('serves scripts without the harness or the bridge when harness is off', async () => {
    const { container } = render(
      <SandboxedHtmlFrame html="<p>foreign</p>" title="t" harness={false} onBridgeMessage={() => {}} />,
    )
    await settle()
    expect(lastRegistered?.html).toContain('<p>foreign</p>')
    // Scripts stay on: `allowScripts` still governs the sandbox directive.
    expect(lastRegistered?.csp).toContain('sandbox allow-scripts')
    // The document itself carries no harness and no bridge script, so there is nothing
    // in the frame that could post a canvas message — `onBridgeMessage` is inert by
    // absence, not by an id that failed to match.
    expect(lastRegistered?.html).not.toContain('postMessage')
    expect(lastRegistered?.html).toContain('Content-Security-Policy')
    expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toBeNull()
  })

  describe('theme re-wrap on toggle (spec §6)', () => {
    afterEach(() => {
      document.documentElement.classList.remove('light', 'dark', 'paper')
    })

    it('re-registers with a matching color-scheme when the resolved theme class changes', async () => {
      document.documentElement.classList.add('light')
      render(<SandboxedHtmlFrame html="<p>x</p>" title="t" />)
      await settle()
      expect(lastRegistered?.html).toContain('color-scheme: light;')

      document.documentElement.classList.remove('light')
      document.documentElement.classList.add('dark')
      // MutationObserver callbacks land as a microtask; flush it the same way `settle`
      // flushes the mocked host promise.
      await settle()

      expect(lastRegistered?.html).toContain('color-scheme: dark;')
    })

    it('does not re-snapshot when an unrelated documentElement class changes (scroll-lock, RTL, ...)', async () => {
      document.documentElement.classList.add('light')
      render(<SandboxedHtmlFrame html="<p>x</p>" title="t" />)
      await settle()
      const snapshotsAfterMount = snapshotThemeTokensCallCount
      expect(snapshotsAfterMount).toBeGreaterThan(0) // sanity: mounting does snapshot once

      document.documentElement.classList.add('scroll-locked')
      await settle()

      // The MutationObserver still fires (the attribute did mutate), but the resolved
      // light/dark/paper class is unchanged, so the guard must bail before re-snapshotting.
      expect(snapshotThemeTokensCallCount).toBe(snapshotsAfterMount)
    })
  })
})

/**
 * Fork: the canvas bridge speaks JSON-RPC over the same `message` channel the harness
 * uses for its `artifact-*` payloads. These pin the ORDER of the two parses, which is
 * load-bearing and was broken once: `parseHarnessMessage` used to hand any
 * nonce-matching payload back untouched, so a bridge message fell through to the fork
 * hook; upstream's mini-apps change made it validate against the harness schema, after
 * which every bridge message was discarded by the handler's `if (!data) return` before
 * the hook could see it. Nothing failed — a message that never arrives looks exactly
 * like a host that never answers — and a pilot canvas panel went blank instead.
 */
describe('SandboxedHtmlFrame — canvas bridge ordering (fork)', () => {
  /** Dispatch a frame→host `message` as the iframe's own window, carrying its nonce. */
  const postFromFrame = async (iframe: HTMLIFrameElement, data: unknown) => {
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data, source: iframe.contentWindow }))
      await Promise.resolve()
    })
  }

  it('routes a JSON-RPC request to the bridge hook, though it is not a harness message', async () => {
    let nonce = ''
    const onBridgeMessage = mock(() => {})
    const { container } = render(
      <SandboxedHtmlFrame
        html="<h1>Canvas</h1>"
        title="Canvas"
        nonceRef={(n: string) => {
          nonce = n
        }}
        onBridgeMessage={onBridgeMessage}
      />,
    )
    await settle()
    const iframe = container.querySelector('iframe')!

    await postFromFrame(iframe, { artifactNonce: nonce, jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} })

    // The assertion that matters: the harness schema rejects this payload, so a hook
    // placed after the harness verdict never runs at all.
    expect(onBridgeMessage).toHaveBeenCalledTimes(1)
  })

  it('still delivers harness messages, so the bridge parse does not swallow them', async () => {
    const onReady = mock(() => {})
    let nonce = ''
    const { container } = render(
      <SandboxedHtmlFrame
        html="<h1>Canvas</h1>"
        title="Canvas"
        onReady={onReady}
        nonceRef={(n: string) => {
          nonce = n
        }}
        onBridgeMessage={mock(() => {})}
      />,
    )
    await settle()
    const iframe = container.querySelector('iframe')!

    await postFromFrame(iframe, { artifactNonce: nonce, type: 'artifact-ready' })

    expect(onReady).toHaveBeenCalledTimes(1)
  })
})

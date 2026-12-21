/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

import { describe, expect, it } from 'bun:test'

import { createElement, type ReactNode } from 'react'
import { renderHook } from '@testing-library/react'

import {
  CanvasActionChannelContext,
  isCanvasReadOnly,
  isPromptReadOnly,
  isToolCallReadOnly,
  pageRunsToolsInProcess,
  queuedCanvasStillValid,
  resolveActiveCanvasRef,
  useInlineCanvasBridge,
} from './canvas-action-channel'
import { uiResourceArtifactId } from './ui-resource'

const msg = (parts: unknown[], metadata?: Record<string, unknown>) =>
  ({ id: 'm', role: 'assistant', parts, metadata }) as never

const uiPart = (toolCallId: string, uri: string) => ({
  type: 'tool-canvas',
  toolCallId,
  state: 'output-available',
  output: { uiResource: { uri, mimeType: 'text/html', html: '<h1/>' } },
})

/** A finished `render_html` call, as the transcript carries it. */
const renderHtmlPart = (toolCallId: string) => ({
  type: 'tool-render_html',
  toolCallId,
  state: 'output-available',
  input: { html: '<h1>страница</h1>' },
  output: { ok: true },
})

describe('isCanvasReadOnly', () => {
  const uiRef = (emittingAgentId: string | null) =>
    ({ uri: 'ui://pnl/x', emittingAgentId, kind: 'ui-resource' }) as const
  const pageRef = (emittingAgentId: string | null) =>
    ({ uri: 'ui://render-html/call-7', emittingAgentId, kind: 'render-html' }) as const

  it('locks a ui:// canvas once another agent is selected', () => {
    expect(isCanvasReadOnly(uiRef('agent-a'), 'agent-b')).toBe(true)
  })

  it('leaves a ui:// canvas writable under the agent that emitted it', () => {
    expect(isCanvasReadOnly(uiRef('agent-a'), 'agent-a')).toBe(false)
  })

  it('leaves a legacy ui:// canvas with no stamp writable', () => {
    expect(isCanvasReadOnly(uiRef(null), 'agent-b')).toBe(false)
  })

  // ⚠⚠ A page is NOT exempt here, and the exemption living in this predicate was a real
  // hole: `ui/prompt` is not dispatched in process — it enqueues a chat turn on whichever
  // agent is selected now — so an exempt page could inject its prompt into a different
  // agent's session, which is the one thing the gate exists to stop.
  it('locks a render_html page too, because ui/prompt reaches the selected agent', () => {
    expect(isCanvasReadOnly(pageRef('agent-a'), 'agent-b')).toBe(true)
  })

  it('is false when there is no canvas at all', () => {
    expect(isCanvasReadOnly(null, 'agent-a')).toBe(false)
  })
})

const uiRef = { uri: 'ui://pnl/x', emittingAgentId: 'agent-a', kind: 'ui-resource' } as const
const pageRef = { uri: 'ui://render-html/call-7', emittingAgentId: 'agent-a', kind: 'render-html' } as const

describe('pageRunsToolsInProcess', () => {
  // ⚠⚠ The confused deputy this answers. `isRenderHtmlPart` accepts a `dynamic-tool`
  // part as well as a typed one, and a dynamic part is how a REMOTE agent's tool calls
  // reach the transcript — so a remote agent can emit a call named `render_html` with
  // any HTML it likes. Dispatching that page's `tools/call` in process would hand it
  // `getAvailableTools`: the local toolset, file reads included, which that agent was
  // deliberately never given (it is sent `mcpServers: []`).
  //
  // Provenance decides, not the tool's name. A page the BUILT-IN agent drew runs here,
  // because "the model's own tools" is literally true of it. Any other page is proxied
  // to the agent that drew it, which performs the dispatch with its own toolset — the
  // path `ui://` canvases have always taken. Both work; neither inherits the other's
  // reach.
  it('runs a page the built-in agent drew', () => {
    expect(pageRunsToolsInProcess(pageRef, true)).toBe(true)
  })

  it('refuses to run a page an ACP agent drew — it is proxied back to that agent', () => {
    expect(pageRunsToolsInProcess(pageRef, false)).toBe(false)
  })

  it('never runs a ui:// canvas, whoever emitted it', () => {
    expect(pageRunsToolsInProcess(uiRef, true)).toBe(false)
  })

  it('is false with no canvas', () => {
    expect(pageRunsToolsInProcess(null, true)).toBe(false)
  })
})

const unstampedPage = { uri: 'ui://render-html/call-7', emittingAgentId: null, kind: 'render-html' } as const

describe('a page with no provenance fails closed', () => {
  // ⚠⚠ The null allowance exists so a LEGACY `ui://` canvas, saved before the stamp
  // field existed, is not locked forever. Extending it to pages was a fail-open: an
  // unstamped page is produced by the abort and error save paths too, and its proxied
  // call would ride to whichever agent is selected now — the one thing the gate exists
  // to stop. Unknown provenance is not a licence; that rule has to hold on BOTH paths,
  // not only on the in-process one.
  it('may not have its tool call proxied to the selected agent', () => {
    expect(isToolCallReadOnly(unstampedPage, 'agent-b', false)).toBe(true)
  })

  // ⚠⚠ Checked on ARRIVAL, not only when the queue drains: with no send queue the
  // handler falls through to `void sendMessage(message)`, which never consults the
  // drain-time guard at all. A gate that only one of two paths passes through is not a
  // gate.
  it('may not have a prompt accepted in the first place', () => {
    expect(isPromptReadOnly(unstampedPage, 'agent-b')).toBe(true)
  })

  it('may not have a queued prompt sent', () => {
    expect(queuedCanvasStillValid(unstampedPage, 'agent-b', true)).toBe(false)
  })

  it('may not run in process either — it is not the built-in agent', () => {
    expect(pageRunsToolsInProcess(unstampedPage, false)).toBe(false)
  })

  // The allowance stays where it was earned.
  it('leaves a legacy ui:// canvas alone', () => {
    const legacy = { uri: 'ui://pnl/x', emittingAgentId: null, kind: 'ui-resource' } as const
    expect(isToolCallReadOnly(legacy, 'agent-b', false)).toBe(false)
    expect(isPromptReadOnly(legacy, 'agent-b')).toBe(false)
    expect(queuedCanvasStillValid(legacy, 'agent-b', true)).toBe(true)
  })
})

describe('queuedCanvasStillValid', () => {
  // The window this closes: the message is judged when it LEAVES the queue, so a user who
  // switches agents in the meantime must not have a page's prompt land in the new session.
  it('drops a queued prompt once the user has switched agents', () => {
    expect(queuedCanvasStillValid(pageRef, 'agent-b', true)).toBe(false)
  })

  it('sends it while the agent that drew the page is still selected', () => {
    expect(queuedCanvasStillValid(pageRef, 'agent-a', true)).toBe(true)
  })

  // A transcript page cannot be replaced the way the panel's single canvas can, so a dead
  // frame nonce says nothing about it.
  it('does not require a live frame for a transcript page', () => {
    expect(queuedCanvasStillValid(pageRef, 'agent-a', false)).toBe(true)
  })

  it('still requires a live frame for a ui:// canvas', () => {
    expect(queuedCanvasStillValid(uiRef, 'agent-a', false)).toBe(false)
    expect(queuedCanvasStillValid(uiRef, 'agent-a', true)).toBe(true)
  })
})

describe('isToolCallReadOnly', () => {
  // The exemption belongs to the DISPATCH, not to the kind: a call that runs here reaches
  // no agent at all, so the agent-switch gate has nothing to protect.
  it('lets a built-in page call its own tools under a different agent', () => {
    expect(isToolCallReadOnly(pageRef, 'agent-b', true)).toBe(false)
  })

  // ⚠ The same page, proxied instead of run here, IS gated — otherwise its call would
  // ride to whichever agent is selected now.
  it('gates that page once the call has to be proxied', () => {
    expect(isToolCallReadOnly(pageRef, 'agent-b', false)).toBe(true)
  })

  it('still locks a ui:// canvas under a different agent', () => {
    expect(isToolCallReadOnly(uiRef, 'agent-b', false)).toBe(true)
  })
})

describe('useInlineCanvasBridge', () => {
  const host = (calls: unknown[][]) =>
    ({
      handleBridgeMessage: (...args: unknown[]) => calls.push(args),
      nonceRef: () => {},
      isReadOnly: false,
      emittingAgentName: null,
    }) as never

  const withHost = (value: unknown) => {
    const Wrapper = ({ children }: { children: ReactNode }) =>
      createElement(CanvasActionChannelContext.Provider, { value: value as never }, children)
    return Wrapper
  }

  const msg = { jsonrpc: '2.0', id: 1, method: 'tools/call' } as never
  const frame = { nonce: 'n1', post: () => {} }

  it('binds the handler to the artifact the card shows', () => {
    const calls: unknown[][] = []
    const { result } = renderHook(() => useInlineCanvasBridge('call-7', true), { wrapper: withHost(host(calls)) })
    result.current.onBridgeMessage?.(msg, frame)
    // The third argument is the whole point: without it the host falls back to the
    // PANEL's artifact, which is how a transcript page ended up with no canvas at all.
    expect(calls).toEqual([[msg, frame, 'call-7']])
  })

  it('offers no bridge while the card is not active', () => {
    const calls: unknown[][] = []
    const { result } = renderHook(() => useInlineCanvasBridge('call-7', false), { wrapper: withHost(host(calls)) })
    expect(result.current.onBridgeMessage).toBeUndefined()
  })

  it('offers no bridge outside a provider, instead of throwing', () => {
    const { result } = renderHook(() => useInlineCanvasBridge('call-7', true))
    expect(result.current).toEqual({})
  })
})

describe('resolveActiveCanvasRef', () => {
  it('resolves a ui:// resource exactly as before, and says so', () => {
    const uri = 'ui://pnl/x'
    const messages = [msg([uiPart('a', uri)])]

    expect(resolveActiveCanvasRef(messages, 't1', uiResourceArtifactId('t1', uri))).toEqual({
      uri,
      emittingAgentId: null,
      kind: 'ui-resource',
    })
  })

  // The whole point of the change: a page the agent drew is an artifact too, and its
  // artifactId is the render_html tool-call id (content-view/context.tsx:45), which can
  // never equal a `uiResourceArtifactId`.
  it('resolves a render_html page by its tool-call id', () => {
    const messages = [msg([renderHtmlPart('call-7')])]

    expect(resolveActiveCanvasRef(messages, 't1', 'call-7')).toEqual({
      uri: 'ui://render-html/call-7',
      emittingAgentId: null,
      kind: 'render-html',
    })
  })

  it('gives two pages in one thread two different uris', () => {
    const messages = [msg([renderHtmlPart('call-7'), renderHtmlPart('call-8')])]

    const first = resolveActiveCanvasRef(messages, 't1', 'call-7')
    const second = resolveActiveCanvasRef(messages, 't1', 'call-8')

    expect(first?.uri).not.toBe(second?.uri)
  })

  it('resolves nothing when the open artifact matches no part', () => {
    const messages = [msg([uiPart('a', 'ui://pnl/x'), renderHtmlPart('call-7')])]

    expect(resolveActiveCanvasRef(messages, 't1', 'call-9')).toBeNull()
  })

  // ⚠⚠ The read-only gate turns on this. Every completed assistant message carries
  // the agent that produced it (`chats/chat-instance.ts:1186`), so a page drawn under
  // one agent must report that agent — reporting null would leave it actionable after
  // a switch, which is exactly what the gate exists to prevent for a `ui://` canvas.
  it('reports the agent that drew the page, so the read-only gate can see it', () => {
    const messages = [msg([renderHtmlPart('call-7')], { emittingAgentId: 'agent-a' })]

    expect(resolveActiveCanvasRef(messages, 't1', 'call-7')?.emittingAgentId).toBe('agent-a')
  })

  it('resolves nothing when no artifact is open', () => {
    expect(resolveActiveCanvasRef([msg([renderHtmlPart('call-7')])], 't1', null)).toBeNull()
  })

  // A page still streaming is not something the bridge can answer for: the frame is not
  // mounted from a half-written document.
  it('ignores a render_html call that has not finished', () => {
    const streaming = { ...renderHtmlPart('call-7'), state: 'input-streaming', output: undefined }

    expect(resolveActiveCanvasRef([msg([streaming])], 't1', 'call-7')).toBeNull()
  })

  // ⚠⚠ A remote agent picks its own tool-call ids, and it can read the transcript, so it
  // can emit a part whose `toolCallId` equals a built-in page's. The scan returns the
  // FIRST match, so the remote page's card would resolve to the BUILT-IN page's ref and
  // be dispatched in process with the local toolset. Ambiguity is therefore reported as
  // unknown provenance, which every gate above already fails closed on.
  it('reports no provenance when two parts claim the same tool-call id', () => {
    const messages = [
      msg([renderHtmlPart('call-7')], { emittingAgentId: 'agent-builtin' }),
      msg([renderHtmlPart('call-7')], { emittingAgentId: 'agent-remote' }),
    ]
    expect(resolveActiveCanvasRef(messages, 't1', 'call-7')?.emittingAgentId).toBeNull()
  })

  it('keeps the stamp when the id is unique', () => {
    const messages = [msg([renderHtmlPart('call-7')], { emittingAgentId: 'agent-builtin' })]
    expect(resolveActiveCanvasRef(messages, 't1', 'call-7')?.emittingAgentId).toBe('agent-builtin')
  })

})

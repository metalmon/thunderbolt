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
  isToolCallReadOnly,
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

describe('isToolCallReadOnly', () => {
  const uiRef = { uri: 'ui://pnl/x', emittingAgentId: 'agent-a', kind: 'ui-resource' } as const
  const pageRef = { uri: 'ui://render-html/call-7', emittingAgentId: 'agent-a', kind: 'render-html' } as const

  // A page's tool call runs the model's OWN tools in this process, so no other agent's
  // offer can be misread — the one message the agent-switch gate has no claim over.
  it('lets a render_html page call tools under a different agent', () => {
    expect(isToolCallReadOnly(pageRef, 'agent-b')).toBe(false)
  })

  it('still locks a ui:// canvas under a different agent', () => {
    expect(isToolCallReadOnly(uiRef, 'agent-b')).toBe(true)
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
})

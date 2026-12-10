/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { filterServerNotifications, type FilterableTransport } from './notification-filter'

type Msg = Record<string, unknown>

/**
 * A transport the MCP client would own: it assigns the three handlers itself.
 *
 * ⚠ `start`/`send`/`close` are here because they are the contract — the library
 * decides an object is a transport by finding them — not because these cases
 * call them. A fake without them is not a transport, and a suite built on one
 * cannot notice when the wrapper stops being one either.
 */
const fakeTransport = (): FilterableTransport => {
  const transport: FilterableTransport = {
    start: async () => {},
    send: async () => {},
    close: async () => {},
  }
  return transport
}

describe('filterServerNotifications', () => {
  /*
   * ⚠⚠ The bridge announces a changed tool list the way the protocol says to.
   * `@ai-sdk/mcp` has no handler for server notifications at all: a message
   * carrying `method` and no `id` is turned into "Unsupported message type" and
   * pushed out as an error. So the one signal that tells us tools arrived is
   * delivered to us as a fault.
   */
  it('turns the protocol notification into a signal instead of an error', () => {
    let changed = 0
    const inner = fakeTransport()
    const wrapped = filterServerNotifications(inner, { onToolsChanged: () => (changed += 1) })
    const seen: Msg[] = []
    wrapped.onmessage = (m) => seen.push(m)

    inner.onmessage?.({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })

    expect(changed).toBe(1)
    expect(seen).toHaveLength(0)
  })

  /*
   * ⚠⚠ And every OTHER notification must be swallowed too. They are dropped
   * silently today; once the client's error channel is wired to the card, each
   * one would surface as a visible connection failure — we would manufacture
   * noise where there was none.
   */
  it('swallows every other server notification rather than making it an error', () => {
    const inner = fakeTransport()
    const wrapped = filterServerNotifications(inner, { onToolsChanged: () => {} })
    const seen: Msg[] = []
    wrapped.onmessage = (m) => seen.push(m)

    inner.onmessage?.({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info' } })
    inner.onmessage?.({ jsonrpc: '2.0', method: 'notifications/prompts/list_changed' })

    expect(seen).toHaveLength(0)
  })

  /** Anything with an id is a request or a reply and belongs to the client. */
  it('passes replies and requests through untouched', () => {
    const inner = fakeTransport()
    const wrapped = filterServerNotifications(inner, { onToolsChanged: () => {} })
    const seen: Msg[] = []
    wrapped.onmessage = (m) => seen.push(m)

    const reply = { jsonrpc: '2.0', id: 7, result: {} }
    const request = { jsonrpc: '2.0', id: 8, method: 'elicitation/create' }
    inner.onmessage?.(reply)
    inner.onmessage?.(request)

    expect(seen).toEqual([reply, request])
  })

  /*
   * ⚠ The client ASSIGNS these in its constructor. A plain object with fields
   * of its own would break the chain: the inner transport calls what it holds,
   * not what the wrapper was handed. Hence setters that delegate.
   */
  it('lets the client install its own close and error handlers', () => {
    const inner = fakeTransport()
    const wrapped = filterServerNotifications(inner, { onToolsChanged: () => {} })
    let closed = false
    const failures: Error[] = []
    wrapped.onclose = () => (closed = true)
    wrapped.onerror = (error) => failures.push(error)

    inner.onerror?.(new Error('Этому устройству здесь подключаться не разрешали'))
    inner.onclose?.()

    expect(failures[0]?.message).toBe('Этому устройству здесь подключаться не разрешали')
    expect(closed).toBe(true)
  })

  /** The client writes it after `initialize`; losing it breaks later requests. */
  it('carries the protocol version through to the real transport', () => {
    const inner = fakeTransport()
    const wrapped = filterServerNotifications(inner, { onToolsChanged: () => {} })
    wrapped.protocolVersion = '2025-06-18'
    expect(inner.protocolVersion).toBe('2025-06-18')
  })

  /** The break and its reason are what the card needs; the wrapper reports both. */
  it('tells the caller the connection ended, with the reason it carried', () => {
    const inner = fakeTransport()
    const ended: (Error | null)[] = []
    const wrapped = filterServerNotifications(inner, { onToolsChanged: () => {}, onClosed: (e) => ended.push(e) })
    wrapped.onclose = () => {}

    inner.onerror?.(new Error('Доступ к 1С на том компьютере выключен.'))
    inner.onclose?.()

    expect(ended).toHaveLength(1)
    expect(ended[0]?.message).toBe('Доступ к 1С на том компьютере выключен.')
  })
})

/*
 * ⚠⚠ The defect this suite missed, and the one that mattered most: the wrapper
 * exposed only the four handler accessors, so `isCustomMcpTransport` in
 * `@ai-sdk/mcp` — `'start' in t && 'send' in t && 'close' in t`, each a
 * function — said no. The library then read the object as a transport CONFIG,
 * found no `type` on it, and threw «Unsupported or invalid transport
 * configuration» for EVERY wrapped server. The probe in the add form builds its
 * own client and kept working, so the form said "connected, 4 tools" while the
 * saved row could not connect at all.
 */
describe('filterServerNotifications — the transport contract', () => {
  const makeInner = () => {
    const calls: string[] = []
    const inner = {
      start: async () => void calls.push('start'),
      send: async (message: unknown) => void calls.push(`send:${JSON.stringify(message)}`),
      close: async () => void calls.push('close'),
      onmessage: undefined as ((m: unknown) => void) | undefined,
      onclose: undefined as (() => void) | undefined,
      onerror: undefined as ((e: Error) => void) | undefined,
    }
    return { inner, calls }
  }

  it('satisfies the duck type the library checks before anything else', () => {
    const { inner } = makeInner()
    const wrapped = filterServerNotifications(inner as never, { onToolsChanged: () => {} })

    for (const member of ['start', 'send', 'close'] as const) {
      expect(typeof (wrapped as Record<string, unknown>)[member]).toBe('function')
    }
  })

  it('forwards each of them to the transport underneath', async () => {
    const { inner, calls } = makeInner()
    const wrapped = filterServerNotifications(inner as never, { onToolsChanged: () => {} })

    await wrapped.start()
    await wrapped.send({ jsonrpc: '2.0', id: 1, method: 'initialize' } as never)
    await wrapped.close()

    expect(calls).toEqual(['start', 'send:{"jsonrpc":"2.0","id":1,"method":"initialize"}', 'close'])
  })
})

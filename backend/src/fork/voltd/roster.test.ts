/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import { describeEmptyRoster, fetchVoltdRoster } from './roster'

/** Minimal scriptable stand-in for the global WebSocket. */
class FakeSocket {
  static last: FakeSocket | null = null
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  sent: string[] = []
  closed = false

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.last = this
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.closed = true
    this.onclose?.()
  }
}

const factory = (url: string, protocols: string[]) => new FakeSocket(url, protocols) as unknown as WebSocket

const message = (payload: unknown) => ({ data: JSON.stringify(payload) }) as MessageEvent

/** Drive a roster fetch, running `script` once the socket has opened. */
const run = async (script: (socket: FakeSocket) => void, timeoutMs = 50) => {
  const promise = fetchVoltdRoster({
    gatewayUrl: 'wss://gateway.internal:8443/acp',
    token: 'minted.jwt.value',
    timeoutMs,
    webSocketFactory: factory,
  })
  const socket = FakeSocket.last!
  socket.onopen?.()
  script(socket)
  return promise
}

const initializeResult = (agents: unknown, brand = 'volt') => ({
  jsonrpc: '2.0',
  id: 1,
  result: { protocolVersion: 1, _meta: { [brand]: { agents } } },
})

describe('fetchVoltdRoster', () => {
  it('offers the bearer as a subprotocol and sends one initialize frame', async () => {
    const roster = await run((socket) => socket.onmessage?.(message(initializeResult([]))))
    expect(roster).toEqual([])

    const socket = FakeSocket.last!
    expect(socket.protocols).toEqual(['volt.acp.v1', 'zeroclaw.acp.v1', 'bearer.minted.jwt.value'])
    expect(socket.sent).toHaveLength(1)
    expect(JSON.parse(socket.sent[0])).toMatchObject({ id: 1, method: 'initialize' })
  })

  it('reads the roster out of the initialize result', async () => {
    const roster = await run((socket) =>
      socket.onmessage?.(
        message(initializeResult([{ alias: 'crm_bot', display_name: 'CRM', default: true }, { alias: 'payroll_bot' }])),
      ),
    )
    expect(roster).toEqual([
      { alias: 'crm_bot', displayName: 'CRM', isDefault: true },
      { alias: 'payroll_bot', displayName: null, isDefault: false },
    ])
  })

  // The gateway's brand is not a contract. Its 0.9.0 rebrand replaced every
  // `zeroclaw` literal with `volt`, the key included, and the roster read as
  // empty with no error on either side — so the reader goes by shape now.
  it.each(['volt', 'zeroclaw', 'whatever-it-is-called-next'])('reads the roster under _meta.%s', async (brand) => {
    const roster = await run((socket) =>
      socket.onmessage?.(message(initializeResult([{ alias: 'ocr', display_name: 'OCR' }], brand))),
    )
    expect(roster).toEqual([{ alias: 'ocr', displayName: 'OCR', isDefault: false }])
  })

  it('finds the roster beside unrelated _meta entries', async () => {
    const roster = await run((socket) =>
      socket.onmessage?.(
        message({
          jsonrpc: '2.0',
          id: 1,
          result: { _meta: { telemetry: { enabled: true }, volt: { agents: [{ alias: 'avk' }] } } },
        }),
      ),
    )
    expect(roster.map((a) => a.alias)).toEqual(['avk'])
  })

  it('treats a gateway with no agent catalogue as an empty roster, not a failure', async () => {
    const roster = await run((socket) => socket.onmessage?.(message({ jsonrpc: '2.0', id: 1, result: {} })))
    expect(roster).toEqual([])
  })

  it('drops entries with no usable alias', async () => {
    const roster = await run((socket) =>
      socket.onmessage?.(message(initializeResult([{ alias: '  ' }, { alias: 7 }, { alias: 'ok' }]))),
    )
    expect(roster.map((a) => a.alias)).toEqual(['ok'])
  })

  it('ignores frames that are not the answer to our request', async () => {
    const roster = await run((socket) => {
      socket.onmessage?.(message({ jsonrpc: '2.0', method: 'session/update', params: {} }))
      socket.onmessage?.(message({ jsonrpc: '2.0', id: 99, result: {} }))
      socket.onmessage?.(message(initializeResult([{ alias: 'crm_bot' }])))
    })
    expect(roster.map((a) => a.alias)).toEqual(['crm_bot'])
  })

  // The distinction matters: an empty roster means "you may use nothing", while a
  // rejection means "we could not ask" — and the provider turns only the latter
  // into a failed discovery response so the client keeps its existing agents.
  it('rejects when the gateway refuses initialize', async () => {
    await expect(
      run((socket) => socket.onmessage?.(message({ jsonrpc: '2.0', id: 1, error: { message: 'unauthorized' } }))),
    ).rejects.toThrow(/unauthorized/)
  })

  it('rejects when the socket closes before answering', async () => {
    await expect(run((socket) => socket.onclose?.())).rejects.toThrow(/closed the socket/)
  })

  it('rejects when the transport fails', async () => {
    await expect(run((socket) => socket.onerror?.())).rejects.toThrow(/socket failed/)
  })

  it('rejects on timeout', async () => {
    await expect(run(() => {}, 10)).rejects.toThrow(/timed out/)
  })

  it('closes the socket on success', async () => {
    await run((socket) => socket.onmessage?.(message(initializeResult([]))))
    expect(FakeSocket.last!.closed).toBe(true)
  })

  it('refuses to probe without a token', async () => {
    await expect(
      fetchVoltdRoster({ gatewayUrl: 'wss://g/acp', token: '  ', webSocketFactory: factory }),
    ).rejects.toThrow(/requires a token/)
  })
})

/*
 * An empty roster is answered with 200 and an empty list, and that reply DELETES
 * the agent rows the device already had. When the gateway changes the shape of
 * `_meta`, every user silently loses every agent and nothing anywhere says why —
 * the comment above `readRoster` has described that failure since the 0.9.0
 * rebrand, and on 16.12 it happened again on a 440 gateway. Describing the empty
 * answer is what turns the next one into a log line instead of an afternoon.
 *
 * Shapes only: the keys seen, never the values. A roster entry carries display
 * names and aliases a deployment may consider its own business.
 */
describe('describeEmptyRoster', () => {
  it('stays silent when the gateway sends no _meta — that is an older build, not a fault', () => {
    expect(describeEmptyRoster({})).toBeNull()
  })

  /*
   * ⚠ An empty array is NOT ordinary and must not be silent. It deletes every
   * agent row the device holds, and it is indistinguishable from "the gateway
   * lost them" without a line saying which. 16.12: the gateway owner could show
   * that all four agents passed every filter on their side, we could show the
   * answer arrived — and neither end could say what was in the frame.
   */
  it('speaks up when the agents array is present but empty', () => {
    expect(describeEmptyRoster({ _meta: { volt: { agents: [] } } })).toContain('empty')
  })

  it('names the _meta keys when none of them carries an agents array', () => {
    const complaint = describeEmptyRoster({ _meta: { volt: { roster: [{ alias: 'gost' }] }, other: {} } })

    expect(complaint).toContain('volt')
    expect(complaint).toContain('other')
  })

  it('counts the entries dropped for want of an alias, and names their keys', () => {
    const complaint = describeEmptyRoster({ _meta: { volt: { agents: [{ name: 'gost' }, { name: 'buh' }] } } })

    expect(complaint).toContain('2')
    expect(complaint).toContain('name')
    expect(complaint).not.toContain('gost')
  })
})

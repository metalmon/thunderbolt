/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Asks a voltd gateway which agents the bearer of a token may use.
 *
 * voltd answers this in the ACP `initialize` result, under
 * `_meta.<vendor>.agents` — so one request/response is the whole exchange. We
 * open the socket, send one frame, read one frame and close; no ACP session is
 * ever started here, which is why this does not build a `ClientSideConnection`
 * from the SDK (that wants a duplex stream and a full client implementation for
 * a handshake we discard immediately). `PROTOCOL_VERSION` still comes from the
 * SDK so the number cannot drift from the one the frontend negotiates.
 */

import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { createStandaloneLogger } from '@/config/logger'
import { getSettings } from '@/config/settings'
import { buildAgentSubprotocols } from '@shared/zeroclaw-acp'

/** Complaints already logged, so a changed gateway says it once and not on every sign-in. */
const complainedAbout = new Set<string>()

/** One entry of voltd's roster, as it appears under `_meta.<vendor>.agents`. */
export type VoltdRosterAgent = {
  alias: string
  displayName: string | null
  isDefault: boolean
}

export type FetchVoltdRosterOptions = {
  /** Gateway ACP endpoint, e.g. `wss://gateway.internal:8443/acp`. */
  gatewayUrl: string
  /** Access token minted for the user whose roster this is. */
  token: string
  timeoutMs?: number
  /** Test seam — production uses the global `WebSocket`. */
  webSocketFactory?: (url: string, protocols: string[]) => WebSocket
}

const defaultTimeoutMs = 10_000

/**
 * Open a short-lived socket to the gateway and return the roster for `token`.
 *
 * Rejects on timeout, transport failure, or a JSON-RPC error — callers must not
 * translate that into an empty roster, because an empty list and "we could not
 * ask" mean opposite things to the client (see `required` on `AgentProvider`).
 *
 * @param options - gateway URL, token, and test seams
 */
export const fetchVoltdRoster = async (options: FetchVoltdRosterOptions): Promise<VoltdRosterAgent[]> => {
  const protocols = buildAgentSubprotocols(options.token)
  if (!protocols) throw new Error('voltd roster requires a token')

  const factory = options.webSocketFactory ?? ((url, p) => new WebSocket(url, p))
  const socket = factory(options.gatewayUrl, protocols)

  return new Promise<VoltdRosterAgent[]>((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs

    let done = false
    const settle = (error: Error | null, agents?: VoltdRosterAgent[]) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // Already closing or closed; nothing to do.
      }
      if (error) reject(error)
      else resolve(agents ?? [])
    }

    // Our own close() in settle() fires onclose, so the guard above is what keeps
    // the success path from being overwritten by the close handler's rejection.
    const timer = setTimeout(() => settle(new Error(`voltd roster timed out after ${timeoutMs}ms`)), timeoutMs)

    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} },
        }),
      )
    }

    socket.onmessage = (event: MessageEvent) => {
      const frame = parseFrame(event.data)
      // The gateway may emit notifications before the reply; ignore anything
      // that is not the answer to our one request.
      if (!frame || frame.id !== 1) return
      if (frame.error) {
        settle(new Error(`voltd rejected initialize: ${frame.error.message ?? 'unknown error'}`))
        return
      }
      const roster = readRoster(frame.result)
      // Once per distinct complaint, not once per request: this runs on every
      // sign-in, and a gateway that changed shape would otherwise fill the log
      // with the same line until someone noticed it.
      if (roster.length === 0) {
        const complaint = describeEmptyRoster(frame.result)
        if (complaint && !complainedAbout.has(complaint)) {
          complainedAbout.add(complaint)
          createStandaloneLogger(getSettings()).warn(
            { gatewayUrl: options.gatewayUrl },
            `voltd roster came back empty: ${complaint}`,
          )
        }
      }
      settle(null, roster)
    }

    socket.onerror = () => settle(new Error('voltd roster socket failed'))
    socket.onclose = () => settle(new Error('voltd closed the socket before answering initialize'))
  })
}

type JsonRpcFrame = {
  id?: unknown
  result?: unknown
  error?: { message?: string }
}

const parseFrame = (data: unknown): JsonRpcFrame | null => {
  if (typeof data !== 'string') return null
  try {
    const parsed: unknown = JSON.parse(data)
    return parsed && typeof parsed === 'object' ? (parsed as JsonRpcFrame) : null
  } catch {
    return null
  }
}

/**
 * Pull the roster out of an `initialize` result, tolerating a gateway that omits
 * `_meta` entirely (an older build, or one with no agent catalogue): that is an
 * empty roster, not a malformed answer.
 *
 * The roster is found by SHAPE — the first `_meta` entry carrying an `agents`
 * array — and not by the vendor key that wraps it. That key is a bare string
 * literal in the gateway's source, so its 0.9.0 rebrand moved the roster from
 * `_meta.zeroclaw.agents` to `_meta.volt.agents` along with every other
 * occurrence of the old name. Reading a fixed key turned that into the worst
 * kind of failure: the handshake succeeded, the principal resolved, the answer
 * came back 200, and the user simply had no agents, with nothing logged at
 * either end. Going by shape also keeps older gateways working.
 *
 * @param result - the `initialize` result object
 */
/**
 * Why an empty roster came back empty, or null when the emptiness is ordinary.
 *
 * ⚠ The empty answer is indistinguishable from a healthy one at every layer
 * above: `/v1/agents` returns 200, and that reply DELETES the agent rows the
 * device already holds. So a shape change at the gateway takes every agent away
 * from every user and says nothing — which is exactly what the comment on
 * {@link readRoster} has warned about since the 0.9.0 rebrand, and what happened
 * again on 16.12 against a v0.9.0-440 gateway. This function is the warning the
 * comment never got round to emitting.
 *
 * Only one emptiness is ordinary and stays silent: no `_meta` at all, which is
 * an older gateway or one with no catalogue. An empty `agents` array is not
 * ordinary — it wipes the device's rows, and whether the gateway meant it or
 * lost them is exactly the question a log line has to answer.
 *
 * Keys only, never values: an entry carries aliases and display names that are
 * the deployment's business, and this ends up in a log.
 */
export const describeEmptyRoster = (result: unknown): string | null => {
  const meta = (result as { _meta?: Record<string, unknown> } | null | undefined)?._meta
  if (!meta || typeof meta !== 'object') return null
  const agents = Object.values(meta)
    .map((entry) => (entry as { agents?: unknown } | null)?.agents)
    .find((candidate) => Array.isArray(candidate))
  if (!Array.isArray(agents)) {
    return `no _meta entry carries an "agents" array; keys seen: ${Object.keys(meta).join(', ') || '(none)'}`
  }
  if (agents.length === 0) {
    return `the gateway sent an empty "agents" array under _meta.${Object.keys(meta).join('/')}`
  }
  const keys = new Set<string>()
  for (const entry of agents) {
    if (entry && typeof entry === 'object') for (const key of Object.keys(entry)) keys.add(key)
  }
  return `${agents.length} roster entries carried no string "alias" and were dropped; their keys: ${[...keys].sort().join(', ') || '(none)'}`
}

const readRoster = (result: unknown): VoltdRosterAgent[] => {
  const meta = (result as { _meta?: Record<string, unknown> } | null | undefined)?._meta
  const agents = Object.values(meta ?? {})
    .map((entry) => (entry as { agents?: unknown } | null)?.agents)
    .find((candidate) => Array.isArray(candidate))
  if (!Array.isArray(agents)) return []

  return agents.flatMap((entry): VoltdRosterAgent[] => {
    const alias = (entry as { alias?: unknown } | null)?.alias
    if (typeof alias !== 'string' || !alias.trim()) return []
    const displayName = (entry as { display_name?: unknown }).display_name
    return [
      {
        alias,
        displayName: typeof displayName === 'string' && displayName.trim() ? displayName : null,
        isDefault: (entry as { default?: unknown }).default === true,
      },
    ]
  })
}

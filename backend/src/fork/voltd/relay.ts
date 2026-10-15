/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `WS /v1/voltd/ws?agent=<alias>` — the ACP hop between the client and a voltd
 * gateway.
 *
 * The client authenticates to us the ordinary way, with its Better Auth bearer on
 * a subprotocol entry (`authorizeWsBearer`, exactly as the Haystack socket does).
 * We then mint that user's short-lived gateway token and open the upstream socket
 * ourselves, so the gateway credential never reaches the client and never needs
 * refreshing there.
 *
 * Not an open proxy: the gateway host comes from configuration alone, and only the
 * `agent` alias travels from the client — into the gateway's own alias namespace,
 * where voltd answers an alias the user may not use with `agent_not_permitted`.
 * Re-checking the roster here would cost a round trip per connection to re-derive
 * a decision the gateway makes anyway.
 */

import { authorizeWsBearer, wsCloseUnauthorized } from '@/auth/ws-bearer-auth'
import { getCorsOriginsList, getSettings } from '@/config/settings'
import { authorizeWsSessionCookie } from '@/fork/auth/ws-session-cookie'
import type { Auth } from '@/auth/elysia-plugin'
import { noopObservability, type ObservabilityRecorder } from '@/proxy/observability'
import { classifyWsCloseCode, wsCloseCodes } from '@/proxy/ws'
import { wsCarrierSubprotocol } from '@shared/ws-bearer'
import type { User } from '@shared/types/auth'
import { buildAgentSubprotocols } from '@shared/zeroclaw-acp'
import { Elysia, type AnyElysia } from 'elysia'
import { isSecureGatewayUrl, readPrincipalGroups, type VoltdTokenService } from './token'

/** Pre-connect queue budget, mirroring the universal proxy's caps. */
const queueBytes = 256 * 1024
const queueMessages = 64

/** How long the gateway gets to finish its handshake before we give up on it. */
const connectTimeoutMs = 10_000

/** Concurrent relayed sessions one user may hold.
 *
 *  This, not a request-rate limiter, is the control that fits here. The app's
 *  `createUserTierRateLimit` reads `ctx.user` populated by the auth macro and
 *  documents itself as a silent no-op without it — and this route cannot use that
 *  macro, because the bearer rides a subprotocol and is validated inside `open`
 *  for the reasons in the file header. Wiring it in anyway would look like a
 *  control and enforce nothing. (`proxy/ws.ts` wires it exactly that way; worth
 *  a separate look, not a copy.) A concurrency cap is also the more useful axis
 *  for a socket a client opens once per agent session and then holds. The sockets are long-lived and
 *  each pins one upstream connection to an on-prem gateway, so an authenticated
 *  client looping `new WebSocket` would otherwise exhaust both ends. */
const defaultMaxSessionsPerUser = 8

/** Close code for exceeding that cap — distinct from the queue cap so the two are
 *  distinguishable in the logs. */
const wsCloseTooManySessions = 4009

/** Exactly what `WebSocket.send` accepts, so relayed frames need no cast. */
type Frame = Parameters<WebSocket['send']>[0]

type RelayState = {
  upstream: WebSocket | null
  ready: boolean
  /** The downstream socket closed. Read by `open` after each await, which is the
   *  only thing that keeps a gateway socket created later from being orphaned. */
  closed: boolean
  /** Set once this socket has been counted against its user's session cap, so
   *  `close` decrements exactly once and no early return leaks a slot. */
  countedUserId: string | null
  openedAt: number
  targetUrl: string
  userId: string
  /** Armed while the gateway handshake is outstanding; cleared by whichever of
   *  open/close/error/timeout happens first. */
  connectTimer: ReturnType<typeof setTimeout> | null
  /** Keeps an idle session alive; see `keepaliveMs` below. */
  pingTimer: ReturnType<typeof setInterval> | null
  pending: Frame[]
  pendingBytes: number
}

/**
 * A relayed session must survive silence. The server closes a socket idle for
 * `idleTimeout` seconds (120 in `index.ts`, chosen for the cloud load balancer),
 * and on this path silence is the normal case: an on-prem model can think for
 * minutes before its first token, and a person reading an answer before typing
 * the next message is silent for longer still. The socket then dies with 1006
 * mid-session, the gateway finishes the turn into a closed writer and drops the
 * answer, and the client reports a lost connection on the following message.
 *
 * A ping costs two frames and resets the idle timer at both ends, so the cap
 * stops mattering instead of being traded for a larger one.
 */
const defaultKeepaliveMs = 30_000

export type CreateVoltdRelayRoutesOptions = {
  auth: Auth
  service: VoltdTokenService
  /** Gateway ACP endpoint, from `VOLTD_URL`. */
  gatewayUrl: string
  /** Test seam — production uses the global `WebSocket`. */
  wsFactory?: (url: string, protocols: string[]) => WebSocket
  /** Per-connection telemetry, the same recorder the universal proxy uses.
   *  Defaults to the no-op so tests and unconfigured callers stay silent. */
  observability?: ObservabilityRecorder
  /** Override the concurrent-session cap. */
  maxSessionsPerUser?: number
  /** How often to ping an idle client. Test seam; production uses the default. */
  keepaliveMs?: number
}

const frameBytes = (frame: Frame): number => {
  if (typeof frame === 'string') return Buffer.byteLength(frame, 'utf-8')
  return frame instanceof Blob ? frame.size : frame.byteLength
}

/**
 * Whether adding `frame` would push the pre-connect queue past either budget.
 * Extracted so the only arithmetic in the relay is testable without a socket.
 *
 * @param pendingCount - frames already queued
 * @param pendingBytes - bytes already queued
 * @param frame - the frame about to be queued
 */
export const exceedsQueueBudget = (pendingCount: number, pendingBytes: number, frame: Frame): boolean =>
  pendingCount + 1 > queueMessages || pendingBytes + frameBytes(frame) > queueBytes

const safeClose = (socket: { close: (code?: number, reason?: string) => void }, code?: number, reason?: string) => {
  try {
    socket.close(code, reason)
  } catch {
    // Already closed.
  }
}

/**
 * Build the relay plugin, or a plugin with no routes when no usable gateway is
 * configured — same inertness as the issuer routes, and the same refusal to dial a
 * cleartext gateway with a minted token.
 *
 * @param options - auth, token service, gateway URL, and the socket seam
 */
export const createVoltdRelayRoutes = (options: CreateVoltdRelayRoutesOptions): AnyElysia => {
  const base = new Elysia({ name: 'voltd-relay' })
  if (!isSecureGatewayUrl(options.gatewayUrl)) return base
  // Elysia's WS hook type is deeply generic and not worth re-deriving: the handlers
  // are structurally correct and driven directly by the tests, so the seam is cast
  // here rather than contorting their signatures to match it.
  return base.ws('/voltd/ws', createVoltdRelayHandlers(options) as never)
}

/** The downstream socket surface the handlers actually use, so tests can supply a
 *  plain object instead of standing up a WebSocket upgrade. */
export type RelayDownstream = {
  data: unknown
  send: (frame: Frame) => unknown
  close: (code?: number, reason?: string) => void
  /** Optional: Bun's socket has it, the test double need not. */
  ping?: (data?: unknown) => unknown
}

/** Where the per-connection state lives: on `ws.data`, which Bun keeps for the life
 *  of the socket, and NOT in a map keyed on the socket object the handler was handed.
 *
 *  Elysia builds a fresh `ElysiaWS` wrapper per callback — `new ElysiaWS(ws, context)`
 *  in `open`, in `message` and in `close` alike — around one shared `data`. Keyed on
 *  the wrapper, `message` looks up the object `open` never stored and finds nothing,
 *  so every frame the client sends is dropped without a word and its ACP handshake
 *  times out thirty seconds later. The universal proxy's own socket stashes its state
 *  the same way (`wsExtras` in `proxy/ws.ts`) for this exact reason. */
type RelayCarrier = { voltdRelay?: RelayState }

const carrierOf = (ws: RelayDownstream): RelayCarrier => ws.data as RelayCarrier

/**
 * The frame as the client sent it. Elysia parses an inbound message by content type,
 * so an ACP request — JSON text — arrives here as a plain object; handing that to
 * `WebSocket.send` stringifies it as `[object Object]`, and the gateway answers the
 * whole connection with a parse error. The universal proxy's socket undoes the same
 * parse for the same reason (`proxy/ws.ts`).
 *
 * @param message - whatever Elysia handed the message handler
 */
export const rawFrame = (message: unknown): Frame => {
  if (typeof message === 'string' || message instanceof ArrayBuffer) {
    return message
  }
  if (message instanceof Uint8Array) {
    // TS 5.7 made Uint8Array generic over its backing buffer, and `send` takes only
    // ArrayBuffer-backed views. A frame off the socket is never SharedArrayBuffer-backed.
    return message as Uint8Array<ArrayBuffer>
  }
  return typeof message === 'object' && message !== null ? JSON.stringify(message) : String(message)
}

/**
 * The socket handlers, separate from the route so the parts worth testing — the
 * close-during-await race and the queue budgets — can be driven directly.
 *
 * @param options - auth, token service, gateway URL, and the socket seam
 */
export const createVoltdRelayHandlers = (options: CreateVoltdRelayRoutesOptions) => {
  const factory = options.wsFactory ?? ((url, protocols) => new WebSocket(url, protocols))
  const observability = options.observability ?? noopObservability
  const maxSessions = options.maxSessionsPerUser ?? defaultMaxSessionsPerUser
  /** Live relayed sessions per user id. Only grows while sockets are open. */
  const sessionsPerUser = new Map<string, number>()

  const release = (state: RelayState) => {
    if (!state.countedUserId) return
    const remaining = (sessionsPerUser.get(state.countedUserId) ?? 1) - 1
    if (remaining > 0) sessionsPerUser.set(state.countedUserId, remaining)
    else sessionsPerUser.delete(state.countedUserId)
    state.countedUserId = null
  }

  return {
    upgrade({ request, set }: { request: Request; set: { headers: Record<string, string> } }) {
      // Echo the carrier so strict clients accept the upgrade; the bearer entry is
      // never echoed, keeping it off `WebSocket.protocol` and out of proxy logs.
      const offered = request.headers.get('sec-websocket-protocol')
      if (offered?.split(',').some((entry) => entry.trim() === wsCarrierSubprotocol)) {
        set.headers['sec-websocket-protocol'] = wsCarrierSubprotocol
      }
    },

    async open(ws: RelayDownstream) {
      // Register before the first await. Authorizing and minting are async, and a
      // client may both send frames and hang up during that window: without the
      // state those frames are dropped unbounded-by-nothing, and without the
      // `closed` flag below the socket we are about to open to the gateway would
      // outlive the client that asked for it, forever.
      const state: RelayState = {
        upstream: null,
        ready: false,
        closed: false,
        countedUserId: null,
        openedAt: Date.now(),
        targetUrl: '',
        userId: '',
        connectTimer: null,
        pingTimer: null,
        pending: [],
        pendingBytes: 0,
      }
      carrierOf(ws).voltdRelay = state

      // Armed before the first await: the client is already connected, and the
      // idle clock runs whether or not we finish authorizing.
      const keepaliveMs = options.keepaliveMs ?? defaultKeepaliveMs
      state.pingTimer = setInterval(() => {
        if (state.closed) return
        try {
          ws.ping?.()
        } catch {
          // The socket went away between the tick and the send; `close` cleans up.
        }
      }, keepaliveMs)
      // Never hold the process open for a heartbeat.
      ;(state.pingTimer as { unref?: () => void }).unref?.()

      const request = (ws.data as unknown as { request?: Request }).request
      const headers = request?.headers ?? new Headers()
      // Bearer first — that is what the desktop client has. Then the session cookie, which
      // is all the web client has: its SSO ends in a redirect and never mints a bearer.
      const user: User | null =
        (await authorizeWsBearer(options.auth, headers.get('sec-websocket-protocol') ?? null)) ??
        (await authorizeWsSessionCookie(options.auth, headers, getCorsOriginsList(getSettings())))
      if (state.closed) return
      if (!user || user.isAnonymous) {
        ws.close(wsCloseUnauthorized, 'unauthorized')
        return
      }

      const alias = new URL(request?.url ?? 'http://localhost/v1/voltd/ws').searchParams.get('agent')?.trim()
      if (!alias) {
        ws.close(wsCloseUnauthorized, 'missing agent parameter')
        return
      }

      state.userId = user.id
      const live = sessionsPerUser.get(user.id) ?? 0
      if (live >= maxSessions) {
        ws.close(wsCloseTooManySessions, 'too many concurrent agent sessions')
        return
      }
      sessionsPerUser.set(user.id, live + 1)
      state.countedUserId = user.id

      const token = await options.service.mint({
        userId: user.id,
        groups: readPrincipalGroups(user),
        email: user.email,
      })
      if (state.closed) return

      const target = new URL(options.gatewayUrl)
      target.searchParams.set('agent', alias)
      state.targetUrl = target.toString()

      const upstream = (() => {
        try {
          return factory(target.toString(), buildAgentSubprotocols(token) ?? [])
        } catch (error) {
          ws.close(wsCloseCodes.internalError, error instanceof Error ? error.message : 'connect failed')
          return null
        }
      })()
      if (!upstream) return
      state.upstream = upstream
      // The client may have hung up between the check above and here; closing the
      // socket we just created is the only way it gets cleaned up, because the
      // close handler already ran and saw no upstream.
      if (state.closed) {
        safeClose(upstream)
        return
      }

      // A gateway that accepts the TCP connection but never completes the
      // handshake would otherwise hold this connection, and its queue, open
      // indefinitely.
      state.connectTimer = setTimeout(() => {
        if (state.ready) return
        safeClose(upstream)
        safeClose(ws, wsCloseCodes.internalError, 'gateway did not complete the handshake')
      }, connectTimeoutMs)
      const clearConnectTimer = () => {
        if (state.connectTimer) clearTimeout(state.connectTimer)
        state.connectTimer = null
      }

      upstream.onopen = () => {
        clearConnectTimer()
        state.ready = true
        for (const frame of state.pending) upstream.send(frame)
        state.pending = []
        state.pendingBytes = 0
      }
      upstream.onmessage = (event: MessageEvent) => ws.send(event.data)
      upstream.onerror = () => {
        clearConnectTimer()
        safeClose(ws, wsCloseCodes.internalError, 'gateway socket failed')
      }
      // Propagate the gateway's own code where it is a valid one to forward, so a
      // 401 on upgrade (no agents for this principal) stays distinguishable from
      // our own failures.
      upstream.onclose = (event: CloseEvent) => {
        clearConnectTimer()
        safeClose(ws, event.code >= 1000 && event.code <= 4999 ? event.code : wsCloseCodes.internalError, event.reason)
      }
    },

    message(ws: RelayDownstream, message: unknown) {
      const state = carrierOf(ws).voltdRelay
      if (!state || state.closed) return
      const frame = rawFrame(message)
      if (state.ready && state.upstream) {
        state.upstream.send(frame)
        // Forwarding is not free: a gateway slower than the client turns the
        // upstream socket's own buffer into an unbounded queue, which the
        // pre-connect budget above does nothing about. Hold it to the same cap.
        if (state.upstream.bufferedAmount > queueBytes) {
          safeClose(ws, wsCloseCodes.queueOverflow, 'gateway backpressure')
        }
        return
      }
      // Still connecting upstream: hold a bounded amount rather than dropping
      // frames silently or growing without limit.
      if (exceedsQueueBudget(state.pending.length, state.pendingBytes, frame)) {
        safeClose(ws, wsCloseCodes.queueOverflow, 'pre-connect queue overflow')
        return
      }
      state.pending.push(frame)
      state.pendingBytes += frameBytes(frame)
    },

    close(ws: RelayDownstream, code?: number) {
      const carrier = carrierOf(ws)
      const state = carrier.voltdRelay
      if (!state) return
      // Set before deleting: `open` may still be mid-await and holds its own
      // reference to this object, which is how it learns not to leave a gateway
      // socket behind.
      state.closed = true
      if (state.connectTimer) clearTimeout(state.connectTimer)
      state.connectTimer = null
      if (state.pingTimer) clearInterval(state.pingTimer)
      state.pingTimer = null
      state.pending = []
      state.pendingBytes = 0
      if (state.upstream) safeClose(state.upstream)
      release(state)
      carrier.voltdRelay = undefined

      // One event per relayed connection, through the same recorder the universal
      // proxy uses, so the relay is not the one hop with no telemetry.
      observability.proxyWsRelay({
        method: 'GET',
        duration_ms: Date.now() - state.openedAt,
        user_id: state.userId,
        request_id: '',
        target_url: state.targetUrl,
        close_code: code ?? 1006,
        error_type: code === undefined ? undefined : classifyWsCloseCode(code),
      })
    },
  }
}

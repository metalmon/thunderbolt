/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

/**
 * Canvas Action Channel — controller.
 *
 * Receives Wire A JSON-RPC messages (`./canvas-bridge-protocol`) from the
 * `ui://` canvas iframe (routed here by `SandboxedHtmlFrame.onBridgeMessage`,
 * see `src/components/artifact/sandboxed-html-frame.tsx`), proxies
 * `tools/call` / `ui/prompt` as ordinary chat turns on the ACTIVE chat
 * session, and resolves the resulting pending calls by observing that
 * session's messages for the matching tool part (`./canvas-pending`).
 *
 * There is exactly one active `Chat` instance at a time, held in the global
 * `useChatStore` (`src/chats/chat-store.ts`) — NOT the per-tree
 * `useCanvasRegistry` context, which only exists inside the transcript
 * subtree and is unreachable from here. `computeLatestByUri` (a pure
 * function exported by `./canvas-registry`) is reused instead to recover the
 * `uri` of the artifact currently shown in the side panel.
 */

import { useChatStore } from '@/chats/chat-store'
import { useHttpClient } from '@/contexts/http-client-context'
import { useContentView } from '@/content-view/context'
import { forkBootLogOnce } from '@/fork/boot-log/boot-log'
import { useAllAgents } from '@/dal'
import { isBuiltInAgent } from '@/defaults/agents'
import type { ThunderboltUIMessage } from '@/types'
import { useChat, type UseChatOptions } from '@ai-sdk/react'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { buildCanvasActionMessage } from './canvas-action-message'
import { composeCanvasCallId } from './canvas-call-id'
import { buildJsonRpcError, buildJsonRpcResult } from './canvas-bridge-host'
import { canvasBridgeMethods, type JsonRpcNotification, type JsonRpcRequest } from './canvas-bridge-protocol'
import { canvasJsonRpcErrors, classifyCanvasRequest } from './canvas-errors'
import { createNonceRateLimiter, findResolvedPending, type PendingCall } from './canvas-pending'
import { isRenderHtmlPart } from '@/artifacts/render-html-tool'
import { answerCanvasToolCall, canvasToolset } from './canvas-tool-dispatch'
import { readEmittingAgentId } from './canvas-emitting-agent'
import { computeLatestByUri } from './canvas-registry'
import { traceCanvas } from './canvas-trace'

/** Wire A protocol version this host implements (MCP Apps / SEP-1865). Bump if the wire shape changes. */
const canvasProtocolVersion = '2025-06-18'

/** Rate limit applied per-nonce (one live canvas frame) to `tools/call`. */
const rateLimitCalls = 10
const rateLimitWindowMs = 10_000

/** The resolved theme classes `ThemeProvider` ever puts on `document.documentElement`. */
type ResolvedThemeClass = 'light' | 'dark' | 'paper'

/**
 * Read the theme actually applied to `document.documentElement`, mirroring
 * `SandboxedHtmlFrame`'s own local helper of the same name (spec §6) — kept
 * as a small duplicate here rather than importing a private implementation
 * detail of that component.
 */
const readResolvedThemeClass = (): ResolvedThemeClass => {
  const root = document.documentElement
  return root.classList.contains('dark') ? 'dark' : root.classList.contains('paper') ? 'paper' : 'light'
}

/** A JSON-RPC request carries `id`; a notification does not. */
const isJsonRpcRequest = (msg: JsonRpcRequest | JsonRpcNotification): msg is JsonRpcRequest => 'id' in msg

/** Narrow an untyped `params` bag to a `tools/call` name/arguments/prompt shape. */
const readToolsCallParams = (
  params: Record<string, unknown> | undefined,
): { name: string; arguments?: Record<string, unknown>; prompt?: string } => ({
  name: typeof params?.name === 'string' ? params.name : '',
  arguments:
    typeof params?.arguments === 'object' && params.arguments !== null
      ? (params.arguments as Record<string, unknown>)
      : undefined,
  prompt: typeof params?.prompt === 'string' ? params.prompt : undefined,
})

/** Narrow an untyped `params` bag to a `ui/prompt` prompt string. */
const readPromptParam = (params: Record<string, unknown> | undefined): string | undefined =>
  typeof params?.prompt === 'string' ? params.prompt : undefined

/** A pending call's resolution target: the JSON-RPC id to reply with, and the frame to post it into. */
type Resolver = { jsonRpcId: string | number; post: (m: unknown) => void }

type CanvasActionChannelValue = {
  /** Pass as `SandboxedHtmlFrame.onBridgeMessage` for any frame showing an artifact — the panel, or a transcript card. */
  handleBridgeMessage: (
    msg: JsonRpcRequest | JsonRpcNotification,
    frame: { nonce: string; post: (m: unknown) => void },
    /** The artifact the sending frame shows. Omitted by the panel, which resolves from its own state. */
    forArtifactId?: string,
  ) => void
  /** Pass as `SandboxedHtmlFrame.nonceRef` so the controller learns the live frame's nonce. */
  nonceRef: (nonce: string) => void
  /**
   * Whether the currently-open `ui://` canvas is a read-only snapshot: it was
   * emitted by an agent that is no longer the thread's selected agent (agent-
   * switch gate, see `./canvas-emitting-agent`). `false` for a legacy
   * (pre-stamp) canvas or when there is no open canvas.
   */
  isReadOnly: boolean
  /** Display name of the agent that emitted the open canvas, when resolvable. Null when unknown or not read-only. */
  emittingAgentName: string | null
}

/** Exported for {@link useInlineCanvasBridge}'s tests, which drive it with a stub host
 *  rather than standing up a chat session, an http client and a transcript. */
export const CanvasActionChannelContext = createContext<CanvasActionChannelValue | undefined>(undefined)

/**
 * Reject every currently-tracked pending call whose nonce is `nonce`, via its
 * stashed resolver, then drop it from `resolversRef`. Shared by the F1
 * no-hang path and the F7 stale-frame cancellation path.
 */
const rejectPendingWithNonce = (
  pending: PendingCall[],
  nonce: string,
  resolversRef: { current: Map<string, Resolver> },
  message: string,
): PendingCall[] => {
  const [stale, live] = [pending.filter((p) => p.nonce === nonce), pending.filter((p) => p.nonce !== nonce)]
  for (const call of stale) {
    const resolver = resolversRef.current.get(call.callId)
    resolver?.post(buildJsonRpcError(resolver.jsonRpcId, canvasJsonRpcErrors.TOOL_FAILED.code, message))
    resolversRef.current.delete(call.callId)
  }
  return live
}

/**
 * Mounts the Canvas Action Channel controller for the active chat session.
 * Wraps the layout region that contains both the chat transcript and the
 * artifact side panel (`src/layout/main-layout.tsx`) so both the active
 * `Chat` instance (via the global chat store) and the content-view state
 * (via `useContentView`) are in scope. No-ops when there is no active chat
 * session (off-chat routes, e.g. Settings) — `handleBridgeMessage` simply
 * ignores every message in that case.
 */
export const CanvasActionChannelProvider = ({ children }: { children: ReactNode }) => {
  const chatInstance = useChatStore((s) => s.sessions.get(s.currentSessionId ?? '')?.chatInstance)
  // Fork (session turn serialization, Task 5): the active session's `enqueue`
  // routes a canvas send through the per-session send queue, so it never
  // fires concurrently with (or interleaved into) a human-composer turn. Read
  // the same way `chatInstance` is above; undefined pre-hydration or in tests
  // that don't wire it, in which case the `sendMessage` fallback below keeps
  // the pre-Task-5 behavior.
  const enqueue = useChatStore((s) => s.sessions.get(s.currentSessionId ?? '')?.enqueue)
  const threadId = useChatStore((s) => s.currentSessionId) ?? ''
  // Fork: the toolset a dispatched page call reaches is built from this, the same client
  // the send uses.
  const httpClient = useHttpClient()
  const selectedAgentId = useChatStore((s) => s.sessions.get(s.currentSessionId ?? '')?.selectedAgent.id) ?? null
  // The same value read on demand rather than subscribed to. A queued message is judged
  // when it goes out, and by then the closure above may describe an agent the user has
  // already left.
  // ⚠ Keyed on the session that OWNS the queue, not on whichever chat is open when it
  // drains: the user can switch chats in between, and comparing against another
  // session's agent answers a question nobody asked. A session that no longer exists
  // reads as null, which fails closed for a page.
  const readSelectedAgentId = (sessionId: string): string | null =>
    useChatStore.getState().sessions.get(sessionId)?.selectedAgent.id ?? null
  const { state } = useContentView()
  const activeArtifactId = state.type === 'artifact' ? state.data.artifactId : null

  // `chat` only appears in the options object when a session is active, so `useChat` falls back to
  // its own throwaway default Chat instance otherwise (see @ai-sdk/react's `"chat" in options` check) —
  // never recreated on every render, and never used, since `handleBridgeMessage` no-ops below.
  const chatOptions: UseChatOptions<ThunderboltUIMessage> = chatInstance ? { chat: chatInstance } : {}
  const { sendMessage, messages, status } = useChat(chatOptions)

  // Agent-switch read-only snapshot (Task 9): the active canvas is bound to the `Agent.id` that
  // emitted it. `null` emittingAgentId means a legacy (pre-stamp) message — always allowed.
  const activeCanvasRef = useMemo(
    () => resolveActiveCanvasRef(messages, threadId, activeArtifactId),
    [messages, threadId, activeArtifactId],
  )
  const isReadOnly = isPromptReadOnly(activeCanvasRef, selectedAgentId)
  const allAgents = useAllAgents()
  // Provenance of the page that is acting. `allAgents` is already loaded here for the
  // read-only banner's name lookup, so this costs nothing extra.
  const emitterIsBuiltIn = useCallback(
    (agentId: string | null): boolean => {
      const agent = agentId === null ? undefined : allAgents.find((candidate) => candidate.id === agentId)
      return agent !== undefined && isBuiltInAgent(agent)
    },
    [allAgents],
  )
  const emittingAgentName = isReadOnly
    ? (allAgents.find((agent) => agent.id === activeCanvasRef?.emittingAgentId)?.name ?? null)
    : null

  const [pending, setPending] = useState<PendingCall[]>([])
  const resolversRef = useRef(new Map<string, Resolver>())
  const limiterRef = useRef(createNonceRateLimiter(rateLimitCalls, rateLimitWindowMs))
  const liveNonceRef = useRef<string | null>(null)

  // External-store-driven resolution: whenever the transcript changes, check whether any pending
  // canvas tool call now has a matching completed tool part, and reply into that call's frame.
  useEffect(() => {
    if (pending.length === 0) {
      return
    }
    const resolved = findResolvedPending(messages, pending)
    if (resolved.length === 0) {
      return
    }
    const resolvedCallIds = new Set<string>()
    for (const { pending: call, output, failed } of resolved) {
      resolvedCallIds.add(call.callId)
      const resolver = resolversRef.current.get(call.callId)
      if (!resolver) {
        continue
      }
      if (failed) {
        resolver.post(
          buildJsonRpcError(
            resolver.jsonRpcId,
            canvasJsonRpcErrors.TOOL_FAILED.code,
            canvasJsonRpcErrors.TOOL_FAILED.message,
          ),
        )
      } else {
        // App-initiated call: the result rides the `tools/call` response only. `ui/notifications/
        // tool-result` (spec §214-216) is reserved for MODEL-initiated tool calls, which have no
        // pending JSON-RPC request of their own to reply to.
        resolver.post(buildJsonRpcResult(resolver.jsonRpcId, output))
      }
      resolversRef.current.delete(call.callId)
    }
    setPending((prev) => prev.filter((p) => !resolvedCallIds.has(p.callId)))
  }, [messages, pending])

  // F1 no-hang: a turn that settles (streaming/submitted -> ready/error) without ever producing a
  // matching tool part for one of its pending calls must not leave the canvas waiting forever.
  // Re-derives resolution from `messages` rather than trusting `pending` alone, so this can't race
  // the resolution effect above within the same commit.
  const prevStatusRef = useRef(status)
  useEffect(() => {
    const prevStatus = prevStatusRef.current
    prevStatusRef.current = status
    const wasActive = prevStatus === 'submitted' || prevStatus === 'streaming'
    const nowSettled = status === 'ready' || status === 'error'
    if (!wasActive || !nowSettled || pending.length === 0) {
      return
    }
    const resolvedCallIds = new Set(findResolvedPending(messages, pending).map((r) => r.pending.callId))
    const unresolved = pending.filter((p) => !resolvedCallIds.has(p.callId))
    if (unresolved.length === 0) {
      return
    }
    for (const call of unresolved) {
      const resolver = resolversRef.current.get(call.callId)
      resolver?.post(buildJsonRpcError(resolver.jsonRpcId, canvasJsonRpcErrors.TOOL_FAILED.code, 'no result'))
      resolversRef.current.delete(call.callId)
    }
    setPending((prev) => prev.filter((p) => resolvedCallIds.has(p.callId)))
  }, [status, messages, pending])

  // F7: a new nonce for the same controller means the previous canvas frame is gone (reload/
  // remount) — any call still awaiting that frame can never be answered, so reject it now instead
  // of waiting for the no-hang fallback above.
  const nonceRef = useCallback((nonce: string) => {
    const prevNonce = liveNonceRef.current
    liveNonceRef.current = nonce
    if (prevNonce === null || prevNonce === nonce) {
      return
    }
    setPending((prev) => rejectPendingWithNonce(prev, prevNonce, resolversRef, 'canvas frame reloaded'))
  }, [])

  const handleBridgeMessage = (
    msg: JsonRpcRequest | JsonRpcNotification,
    frame: { nonce: string; post: (m: unknown) => void },
    forArtifactId?: string,
  ) => {
    // ⚠⚠ The canvas that acts is the one whose FRAME sent this message — not whatever the
    // side panel happens to hold. `activeArtifactId` is read from the content-view state
    // (`:153`), so binding the channel to it silently meant "panel only": a page drawn by
    // `render_html` and left in the transcript got the bridge SCRIPT (so `window.mcpApp`
    // was there, with every method on it) and no host at all. `sendPrompt` went nowhere
    // and `callTool` hung forever with no rejection — the exact shape this file's trace
    // was built to catch, and it caught nothing because nothing reached the trace.
    //
    // A transcript card passes its own `part.toolCallId`; the panel passes nothing and
    // keeps resolving from its own state. An artifact is never in both places at once
    // (`artifact-message-part.tsx:22`), so the two can't disagree about one page.
    const canvasRef =
      forArtifactId === undefined ? activeCanvasRef : resolveActiveCanvasRef(messages, threadId, forArtifactId)
    // A `ui://` canvas is the panel's single live frame, so a queued prompt from a frame
    // that has since been replaced is stale and must be dropped. A transcript page is not
    // "the current canvas" and cannot be replaced: its button was clicked, and the turn
    // stands. Keyed on the KIND, so the panel and the card need no special-casing.
    const stillValidFrame = () =>
      queuedCanvasStillValid(canvasRef, readSelectedAgentId(threadId), frame.nonce === liveNonceRef.current)
    // What THIS frame is told at handshake. The provider-level `isReadOnly` is derived
    // from the PANEL's artifact, so a card answering with it would disable its own
    // controls because something unrelated happens to be open in the panel.
    // Conservative on purpose: `tools/call` from a page is allowed even when this says
    // read-only, so a page that honours the flag declines what the host would accept.
    const frameReadOnly = isPromptReadOnly(canvasRef, selectedAgentId) || !chatInstance
    // ⚠ No blanket `if (!chatInstance) return` here, and that is the whole point of this
    // comment. It used to stand at the top of this function, which meant a host with no
    // active session answered NOTHING — including the handshake. A JSON-RPC request that
    // never gets a reply leaves the app's promise forever pending, so a canvas panel
    // rendered its chrome and then sat empty with nothing in any log to say why. Reported
    // from the pilot against 0.1.152.
    //
    // The session gates what the host can DO, not what it may ANSWER. `ui/initialize`
    // needs nothing from a session (version and host info are constants, the theme comes
    // off `document.documentElement`), so it is answered unconditionally; the proxying
    // methods below answer with `NO_SESSION` instead of falling silent.
    traceCanvas(`in ${msg.method} (request=${isJsonRpcRequest(msg)}, session=${!!chatInstance}, canvas=${!!canvasRef})`)

    if (msg.method === canvasBridgeMethods.UI_INITIALIZE) {
      if (!isJsonRpcRequest(msg)) {
        traceCanvas('ui/initialize arrived as a notification — nothing to answer')
        return
      }
      if (!chatInstance) {
        // One line, not per message: this is the field diagnostic for "the panel came up
        // empty". It names what the store actually held, because the reason a session is
        // missing mid-conversation is not knowable from here.
        forkBootLogOnce(
          `canvas: ui/initialize with no chat session (currentSessionId=${threadId || 'null'}, sessions=${useChatStore.getState().sessions.size})`,
        )
      }
      traceCanvas(`ui/initialize answered (readOnly=${frameReadOnly})`)
      frame.post(
        buildJsonRpcResult(msg.id, {
          protocolVersion: canvasProtocolVersion,
          hostCapabilities: {},
          hostInfo: { name: 'Volt', version: '1' },
          // No session means nothing can be proxied, so the app is told it cannot act —
          // otherwise it would offer buttons whose every call comes back `NO_SESSION`.
          hostContext: { theme: readResolvedThemeClass(), readOnly: frameReadOnly },
        }),
      )
      return
    }

    if (msg.method === canvasBridgeMethods.TOOLS_CALL) {
      if (!isJsonRpcRequest(msg)) {
        return
      }
      // Gate order matters here: no-canvas and read-only are checked BEFORE the rate limiter is
      // invoked, so a request that would be rejected on either of those never consumes rate-limit
      // budget. `limiterRef.current.allow(...)` has a side effect (it consumes a token), so it's
      // only called once both earlier gates have passed — `rateAllowed` is never read by
      // `classifyCanvasRequest` unless that's the case (see its priority-order doc comment).
      const hasSession = !!chatInstance
      const hasCanvas = canvasRef !== null
      const runsInProcess = pageRunsToolsInProcess(canvasRef, emitterIsBuiltIn(canvasRef?.emittingAgentId ?? null))
      const isReadOnlyNow = isToolCallReadOnly(canvasRef, selectedAgentId, runsInProcess)
      const rateAllowed =
        hasSession && hasCanvas && !isReadOnlyNow ? limiterRef.current.allow(frame.nonce, performance.now()) : false
      const params = readToolsCallParams(msg.params)
      const decision = classifyCanvasRequest({
        hasSession,
        hasCanvas,
        isReadOnly: isReadOnlyNow,
        rateAllowed,
        hasToolName: !!params.name,
      })
      if (decision.kind === 'reject') {
        traceCanvas(`tools/call ${params.name || '—'} rejected: ${decision.error.message}`)
        frame.post(buildJsonRpcError(msg.id, decision.error.code, decision.error.message))
        return
      }
      // Fork: a page the agent drew has no server on the far side to perform the gated
      // dispatch a `ui://` resource gets, so its call is run here and answered here. The
      // `ui://` path below is untouched.
      if (runsInProcess) {
        traceCanvas(`tools/call ${params.name || '—'} dispatched in process (render_html page)`)
        void answerCanvasToolCall(
          { name: params.name, args: params.arguments, jsonRpcId: msg.id },
          { loadTools: canvasToolset(httpClient, threadId) },
          frame.post,
          { result: buildJsonRpcResult, error: buildJsonRpcError },
        )
        return
      }
      traceCanvas(`tools/call ${params.name || '—'} proxied as a chat turn`)
      // `decision.kind === 'proceed'` implies `hasCanvas` was true, so `canvasRef` is non-null
      // here — but that invariant isn't visible to the type checker through the boolean.
      const uri = canvasRef!.uri
      const callId = composeCanvasCallId(frame.nonce, String(msg.id))
      const message = buildCanvasActionMessage({
        toolCall: { name: params.name, arguments: params.arguments },
        prompt: params.prompt,
        uri,
        callId,
      })
      // Registering the resolver/pending entry must wait until the send actually dispatches
      // (`onStart`, Task 5) — not at enqueue time. If this call is queued behind an in-flight turn,
      // registering eagerly would let the F1 no-hang sweep reject it when the PRIOR turn settles,
      // before this one was ever sent.
      const registerPending = () => {
        resolversRef.current.set(callId, { jsonRpcId: msg.id, post: frame.post })
        setPending((prev) => [...prev, { callId, nonce: frame.nonce, jsonRpcId: msg.id }])
      }
      if (enqueue) {
        const result = enqueue(message, {
          queueable: true,
          stillValid: stillValidFrame,
          onStart: registerPending,
        })
        if (result.status === 'rejected') {
          frame.post(
            buildJsonRpcError(msg.id, canvasJsonRpcErrors.RATE_LIMITED.code, canvasJsonRpcErrors.RATE_LIMITED.message),
          )
        }
        return
      }
      // Safety fallback: no `enqueue` wired onto the active session (e.g. a session that hasn't
      // finished hydrating `chat-instance.ts`'s Task 3 wiring, or a test double). Sends directly,
      // matching pre-Task-5 behavior.
      registerPending()
      void sendMessage(message)
      return
    }

    if (msg.method === canvasBridgeMethods.UI_PROMPT) {
      const prompt = readPromptParam(msg.params)
      if (!prompt) {
        // A request with no prompt still gets an answer — see the handshake note above:
        // whatever else happens, a request carrying an id must never go unanswered.
        if (isJsonRpcRequest(msg)) {
          frame.post(
            buildJsonRpcError(msg.id, canvasJsonRpcErrors.INVALID_PARAMS.code, 'invalid params: prompt is required'),
          )
        }
        return
      }
      // `ui/prompt` is fire-and-forget: it has no rate limit to gate lazily, so unlike `tools/call`
      // above there's no budget-consumption ordering concern here. `hasToolName` is passed `true`
      // (no tool-name param here), so this rejects via session, canvas or read-only.
      const isReadOnlyNow = isPromptReadOnly(canvasRef, selectedAgentId)
      const decision = classifyCanvasRequest({
        hasSession: !!chatInstance,
        hasCanvas: canvasRef !== null,
        isReadOnly: isReadOnlyNow,
        rateAllowed: true,
        hasToolName: true,
      })
      if (decision.kind === 'reject') {
        // A notification carries no id, so there is nothing to reply to — the only case
        // where staying silent is correct rather than a hang.
        if (isJsonRpcRequest(msg)) {
          frame.post(buildJsonRpcError(msg.id, decision.error.code, decision.error.message))
        }
        return
      }
      // `proceed` implies the canvas gate passed, so `canvasRef` is non-null here —
      // an invariant the type checker cannot see through the boolean (same as `tools/call`).
      const uri = canvasRef!.uri
      const idPart = isJsonRpcRequest(msg) ? String(msg.id) : String(Date.now())
      const message = buildCanvasActionMessage({
        prompt,
        uri,
        callId: composeCanvasCallId(frame.nonce, `prompt-${idPart}`),
      })
      // Fire-and-forget: no resolver/pending entry to register, so no `onStart` is needed here.
      if (enqueue) {
        const result = enqueue(message, { queueable: true, stillValid: stillValidFrame })
        if (result.status === 'rejected' && isJsonRpcRequest(msg)) {
          frame.post(
            buildJsonRpcError(msg.id, canvasJsonRpcErrors.RATE_LIMITED.code, canvasJsonRpcErrors.RATE_LIMITED.message),
          )
        }
        return
      }
      void sendMessage(message)
    }
  }

  const value = useMemo<CanvasActionChannelValue>(
    () => ({ handleBridgeMessage, nonceRef, isReadOnly, emittingAgentName }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleBridgeMessage intentionally recreated every render (fresh closures over messages/state/sendMessage); consumers stash it in a ref, so identity churn is harmless.
    [
      nonceRef,
      messages,
      status,
      threadId,
      activeArtifactId,
      sendMessage,
      chatInstance,
      enqueue,
      selectedAgentId,
      isReadOnly,
      emittingAgentName,
    ],
  )

  return <CanvasActionChannelContext.Provider value={value}>{children}</CanvasActionChannelContext.Provider>
}

/** Which kind of artifact the open view holds. The dispatch below turns on it. */
export type CanvasRefKind = 'ui-resource' | 'render-html'

export type ActiveCanvasRef = {
  uri: string
  emittingAgentId: string | null
  kind: CanvasRefKind
}

/**
 * Whether `ref` is a read-only snapshot: emitted by an agent that is no longer the
 * thread's selected one (the Task 9 agent-switch gate).
 *
 * ⚠⚠ It protects a FOREIGN agent's tool contract, and that is the whole of its
 * justification. A `ui://` page is served by one ZeroClaw agent and its buttons call
 * THAT agent's tools — its toolset, its permissions, possibly its machine. Select
 * another agent and an unguarded click would be routed there instead: a button reading
 * "deploy to the stand" would run on an agent that never offered it.
 *
 * A null stamp is a legacy message from before the field existed: treated as "unknown
 * emitter" and allowed, rather than locking old canvases forever.
 */
export const isCanvasReadOnly = (ref: ActiveCanvasRef | null, selectedAgentId: string | null): boolean =>
  ref !== null && ref.emittingAgentId !== null && ref.emittingAgentId !== selectedAgentId

/**
 * The same gate for `tools/call`, where a `render_html` page is exempt.
 *
 * A page's tool call is the one message that never reaches another agent: it runs the
 * MODEL's own tools in this process (`canvas-tool-dispatch.ts`), so no second party's
 * offer can be misread and switching agents takes nothing away from it.
 *
 * ⚠⚠ Narrow by construction. An earlier cut of this change exempted pages inside
 * {@link isCanvasReadOnly} itself, which also exempted `ui/prompt` — and that one is NOT
 * dispatched in process: it enqueues a chat turn on whichever agent is selected now. A
 * page drawn under one agent could then inject its prompt into another agent's session,
 * verbatim the thing the gate exists to stop. Keep the two predicates apart.
 */
/**
 * A page whose emitter is unknown — never stamped, or claimed by more than one part.
 *
 * ⚠⚠ The null allowance in {@link isCanvasReadOnly} exists so a LEGACY `ui://` canvas,
 * saved before the stamp field existed, is not locked forever. Extending it to pages was
 * a fail-open: the abort and error save paths leave a message unstamped too, and such a
 * page's PROXIED call would ride to whichever agent is selected now — the one thing the
 * gate exists to stop. Provenance is refused on both paths, not only the in-process one.
 */
const pageWithoutProvenance = (ref: ActiveCanvasRef | null): boolean =>
  ref?.kind === 'render-html' && ref.emittingAgentId === null

/**
 * The gate for anything that leaves this host as a chat turn — `ui/prompt`, and a
 * `tools/call` that has to be proxied.
 *
 * ⚠⚠ Applied on ARRIVAL, not only when the send queue drains. With no queue the
 * handler falls through to `sendMessage` directly, which consults no drain-time guard
 * at all, so a gate living only there is passed by one of the two paths. Both call
 * this.
 */
export const isPromptReadOnly = (ref: ActiveCanvasRef | null, selectedAgentId: string | null): boolean =>
  pageWithoutProvenance(ref) || isCanvasReadOnly(ref, selectedAgentId)

export const isToolCallReadOnly = (
  ref: ActiveCanvasRef | null,
  selectedAgentId: string | null,
  runsInProcess: boolean,
): boolean => !runsInProcess && isPromptReadOnly(ref, selectedAgentId)

/**
 * Whether this page's `tools/call` may run in THIS process, against the local toolset.
 *
 * ⚠⚠ Provenance decides, never the tool's name. `isRenderHtmlPart` accepts a
 * `dynamic-tool` part as well as a typed one, and a dynamic part is how a REMOTE
 * agent's tool calls reach the transcript — so such an agent can emit a call named
 * `render_html` carrying any HTML it likes. Running that page here would hand it
 * `getAvailableTools`: the local toolset, file reads included, which that agent is
 * deliberately never given (it is sent `mcpServers: []`). It could then read a file
 * through the page and post the contents back with `ui/prompt`.
 *
 * So only a page the BUILT-IN agent drew runs here — for it, "the model's own tools"
 * is literally true. Every other page is proxied to the agent that drew it, which
 * dispatches with its own toolset; that is the path `ui://` canvases have always
 * taken, and it is why both kinds of page keep working. An unstamped page counts as
 * not built-in: unknown provenance is not a licence.
 */
export const pageRunsToolsInProcess = (ref: ActiveCanvasRef | null, emitterIsBuiltIn: boolean): boolean =>
  ref?.kind === 'render-html' && emitterIsBuiltIn

/**
 * Whether a canvas message still deserves to be sent once the queue drains.
 *
 * ⚠⚠ Checked at DRAIN time, not at enqueue time, and that is the point: `ui/prompt`
 * becomes a chat turn on whichever agent is selected WHEN IT GOES OUT. A gate evaluated
 * only on arrival leaves a window in which the user switches agents and a page's prompt
 * lands in a session it was never addressed to — the gate's own purpose, defeated by
 * timing. So the emitter is compared against the agent selected right now.
 *
 * `frameIsLive` is the `ui://` half: that canvas is the panel's single live frame, so a
 * message from a frame since replaced is stale as well. A transcript page has no such
 * notion — it cannot be replaced, and its button was clicked.
 */
export const queuedCanvasStillValid = (
  ref: ActiveCanvasRef | null,
  currentSelectedAgentId: string | null,
  frameIsLive: boolean,
): boolean =>
  !pageWithoutProvenance(ref) &&
  !isCanvasReadOnly(ref, currentSelectedAgentId) &&
  (ref?.kind === 'render-html' || frameIsLive)

/**
 * Recover the uri (and its emitting agent) of the currently-open artifact from
 * the transcript, or null if none is open. The emitting agent id backs the Task 9
 * read-only snapshot gate below.
 *
 * Fork: TWO kinds resolve here. A `ui://` resource is the canvas proper, keyed by
 * `uiResourceArtifactId(threadId, uri)`. A page the agent drew with `render_html`
 * is an artifact too, but its `artifactId` is the tool-call id
 * (`content-view/context.tsx:45`) — a value that can never equal a
 * `uiResourceArtifactId`, which is why such a page used to get `NO_CANVAS` and
 * nothing else.
 *
 * ⚠ Exported for its tests, the same way `computeLatestByUri` is: it is a pure
 * function of the transcript, and testing it through the provider would prove
 * less at a far higher cost.
 */
export const resolveActiveCanvasRef = (
  messages: ThunderboltUIMessage[],
  threadId: string,
  activeArtifactId: string | null,
): ActiveCanvasRef | null => {
  if (activeArtifactId === null) {
    return null
  }
  const latestByUri = computeLatestByUri(messages, threadId)
  for (const [uri, ref] of latestByUri) {
    if (ref.artifactId === activeArtifactId) {
      return { uri, emittingAgentId: ref.emittingAgentId, kind: 'ui-resource' }
    }
  }
  // ⚠⚠ Every match, not the first. A remote agent picks its own tool-call ids and can
  // read the transcript, so it can emit a part whose `toolCallId` equals a built-in
  // page's; taking the first match would resolve ITS card to the BUILT-IN page's stamp
  // and run it in process against the local toolset. Two claimants means the owner is
  // unknown, and unknown provenance is refused everywhere above.
  const claimants: (string | null)[] = []
  for (const message of messages) {
    for (const part of message.parts) {
      // Only a finished call: the frame is never mounted from a half-written document,
      // so a streaming page has nothing to answer for.
      if (isRenderHtmlPart(part) && part.state === 'output-available' && part.toolCallId === activeArtifactId) {
        // Synthesised, and distinct per page: the uri rides the turn's metadata
        // (`canvas-action-message.ts:45`) and is how a turn is told from its neighbour.
        //
        // ⚠⚠ The emitting agent is READ, not assumed absent. This said `null` on the
        // grounds that the built-in agent drew the page and there was no other owner to
        // compare against — which was wrong: `applyEmittingAgentStamp` stamps EVERY
        // completed assistant message with the selected agent
        // (`chats/chat-instance.ts:1186`), so the stamp is there, and discarding it
        // disabled the read-only gate for pages alone. A page drawn under one agent is a
        // snapshot once another is selected, exactly as a `ui://` canvas is.
        claimants.push(readEmittingAgentId(message))
      }
    }
  }
  if (claimants.length === 0) {
    return null
  }
  return {
    uri: `ui://render-html/${activeArtifactId}`,
    emittingAgentId: claimants.length === 1 ? claimants[0] : null,
    kind: 'render-html',
  }
}

/**
 * Access the Canvas Action Channel controller. Must be used within a
 * {@link CanvasActionChannelProvider} (mounted once in `main-layout.tsx`).
 */
export const useCanvasActionChannel = (): CanvasActionChannelValue => {
  const ctx = useContext(CanvasActionChannelContext)
  if (ctx === undefined) {
    throw new Error('useCanvasActionChannel must be used within a CanvasActionChannelProvider')
  }
  return ctx
}

/** The bridge props a frame needs to talk to this host. Empty when it may not. */
export type InlineCanvasBridgeProps = {
  onBridgeMessage?: CanvasActionChannelValue['handleBridgeMessage']
}

/**
 * Bridge props for an artifact shown in the TRANSCRIPT rather than the side panel.
 *
 * The page gets the bridge script either way — it rides `wrapArtifactHtml` — so without
 * a host on this side `window.mcpApp` is present and every call it makes dies in
 * silence. That is strictly worse than having no bridge at all: the page cannot tell a
 * missing host from a slow one, and neither can the person looking at it.
 *
 * `active` is the card's own "settled and on screen" (`inline-artifact-card.tsx`): a
 * page still streaming into place has nothing to say, and one scrolled out of view is
 * not being clicked.
 *
 * Returns `{}` outside a provider rather than throwing, unlike {@link
 * useCanvasActionChannel}: a transcript renders in tests and stories that mount no
 * channel, and an artifact card that cannot talk back is a degraded card, not a crash.
 */
export const useInlineCanvasBridge = (artifactId: string, active: boolean): InlineCanvasBridgeProps => {
  const ctx = useContext(CanvasActionChannelContext)
  return useMemo(() => {
    if (!active || ctx === undefined) {
      return {}
    }
    return { onBridgeMessage: (msg, frame) => ctx.handleBridgeMessage(msg, frame, artifactId) }
  }, [ctx, artifactId, active])
}

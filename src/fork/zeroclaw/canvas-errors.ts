/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

/**
 * Named Wire A JSON-RPC error codes/messages used by the Canvas Action
 * Channel controller (`./canvas-action-channel`). Centralizing them here
 * removes the previous duplication (the read-only error was inlined
 * verbatim at two call sites) and gives {@link classifyCanvasRequest} a
 * single source of truth to return from. Codes are preserved verbatim from
 * the prior inline literals — this is a pure rename, not a protocol change.
 * Messages are protocol-facing (sent to the `ui://` iframe app), so they
 * stay in English and are not run through i18n.
 */
export const canvasJsonRpcErrors = {
  /** A tool call the app proxied through us failed, or its owning frame is gone (F1 no-hang / F7 reload). */
  TOOL_FAILED: { code: -32000, message: 'tool failed' },
  /** No `ui://` canvas is currently open in the side panel. */
  NO_CANVAS: { code: -32001, message: 'no active canvas' },
  /**
   * There is no active chat session to proxy the call through, so the host cannot act on
   * the app's behalf — off-chat routes, or before the session has hydrated.
   *
   * Exists because the controller used to drop these requests without answering, and a
   * JSON-RPC request that never gets a reply hangs the app's promise for good: a panel
   * showed as empty with nothing in any log. An answer the app can read beats silence
   * even when the answer is "no".
   */
  NO_SESSION: { code: -32002, message: 'no active chat session' },
  /** The open canvas was emitted by an agent that is no longer selected (agent-switch read-only snapshot). */
  READ_ONLY: { code: -32003, message: 'canvas is a read-only snapshot (agent changed)' },
  /** The per-nonce `tools/call` rate limit (`./canvas-pending`'s `createNonceRateLimiter`) rejected this call. */
  RATE_LIMITED: { code: -32005, message: 'rate limited' },
  /** A `tools/call` request is missing its required `name` param. */
  INVALID_PARAMS: { code: -32602, message: 'invalid params: name is required' },
  /**
   * The named tool is not in this build's toolset. Fork: a page the agent drew calls
   * tools by name, and the names depend on the build and on the user's settings, so a
   * page cannot know them in advance — an answer it can read beats a silent nothing.
   */
  NO_SUCH_TOOL: { code: -32006, message: 'no such tool' },
  /** The arguments did not match the tool's schema. */
  BAD_ARGUMENTS: { code: -32007, message: 'arguments do not match the tool schema' },
} as const

/** The outcome of {@link classifyCanvasRequest}: either proceed, or reject with a named error. */
export type CanvasRequestDecision = { kind: 'proceed' } | { kind: 'reject'; error: { code: number; message: string } }

/**
 * Pure gate-ordering decision for a canvas-proxied request (`tools/call`, or
 * `ui/prompt` when its own guards apply — see the controller for how each
 * caller maps its own checks onto these booleans). Checked in priority
 * order so a request rejected by an earlier gate never reaches a later one:
 *
 * 1. no active chat session (`NO_SESSION`)
 * 2. no active canvas (`NO_CANVAS`)
 * 3. read-only snapshot, agent switched (`READ_ONLY`)
 * 4. rate limit exhausted (`RATE_LIMITED`)
 * 5. missing tool name, `tools/call` only (`INVALID_PARAMS`)
 * 6. otherwise proceed
 *
 * The session gate is first because it is the broadest: without it nothing can be
 * proxied at all, so reporting a narrower reason would misdirect whoever reads it.
 *
 * `rateAllowed` reflects a limiter call that has a side effect (it consumes
 * a token) — callers MUST NOT call the limiter until after they've confirmed
 * `hasCanvas` and `!isReadOnly` themselves, so a request that this function
 * would reject on an earlier gate never consumes rate-limit budget. This
 * function itself is pure; it only decides, never calls the limiter.
 */
export const classifyCanvasRequest = (input: {
  /** An active chat session exists to proxy the call through. */
  hasSession: boolean
  hasCanvas: boolean
  isReadOnly: boolean
  rateAllowed: boolean
  /** For `tools/call` param validation; pass `true` for callers with no tool-name param (e.g. `ui/prompt`). */
  hasToolName: boolean
}): CanvasRequestDecision => {
  if (!input.hasSession) {
    return { kind: 'reject', error: canvasJsonRpcErrors.NO_SESSION }
  }
  if (!input.hasCanvas) {
    return { kind: 'reject', error: canvasJsonRpcErrors.NO_CANVAS }
  }
  if (input.isReadOnly) {
    return { kind: 'reject', error: canvasJsonRpcErrors.READ_ONLY }
  }
  if (!input.rateAllowed) {
    return { kind: 'reject', error: canvasJsonRpcErrors.RATE_LIMITED }
  }
  if (!input.hasToolName) {
    return { kind: 'reject', error: canvasJsonRpcErrors.INVALID_PARAMS }
  }
  return { kind: 'proceed' }
}

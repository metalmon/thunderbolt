/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

/**
 * Catch server notifications before `@ai-sdk/mcp` turns them into errors.
 *
 * The protocol says a server announces a changed tool list with
 * `notifications/tools/list_changed`, and the bridge sends it. The client
 * library has no handler for server notifications at all: a message carrying
 * `method` and no `id` is rejected as "Unsupported message type" and pushed out
 * through the uncaught-error channel. So the one signal saying "the tools are
 * here now" reaches us disguised as a fault, and the tool list is never
 * re-fetched — a human presses Allow on the bridge and nothing happens.
 *
 * ⚠⚠ Every OTHER notification is swallowed too, and that is deliberate.
 * They vanish silently today. Once the error channel is wired to the card (so a
 * refusal's text can be shown), each stray `notifications/message` would become
 * a visible connection failure — we would be manufacturing noise where there
 * was none.
 *
 * ⚠ Written as delegating accessors rather than a plain object: the client
 * ASSIGNS `onmessage`, `onclose`, `onerror` and `protocolVersion` onto whatever
 * it is handed, while the real transport calls the handlers it holds itself. A
 * flat copy breaks the chain in both directions. Same shape as
 * `installProtocolVersionSetter` in `src/lib/mcp-transport.ts`.
 */

type AnyMessage = Record<string, unknown>

/** The parts of an MCP transport this wrapper has to stand in front of. */
export type FilterableTransport = {
  onmessage?: (message: AnyMessage) => void
  onclose?: () => void
  onerror?: (error: Error) => void
  protocolVersion?: string
}

export type NotificationHandlers = {
  /** The server says its tool list changed: re-ask, do not reconnect. */
  onToolsChanged: () => void
  /**
   * The connection ended, with the reason it carried if there was one.
   *
   * The bridge closes with a sentence written for a person ("this device was
   * not allowed to connect here"), and nothing downstream preserves it: the
   * library's `onclose` takes no argument and replaces everything with
   * "Connection closed".
   */
  onClosed?: (reason: Error | null) => void
}

const isServerNotification = (message: AnyMessage): boolean =>
  typeof message.method === 'string' && message.id === undefined

/**
 * Wrap a transport so server notifications become signals instead of errors.
 *
 * @param inner The real transport; it keeps receiving everything it should.
 * @param handlers What to do with the notifications we intercept.
 */
export const filterServerNotifications = <T extends FilterableTransport>(
  inner: T,
  handlers: NotificationHandlers,
): FilterableTransport => {
  let onmessage: ((message: AnyMessage) => void) | undefined
  let onclose: (() => void) | undefined
  let onerror: ((error: Error) => void) | undefined
  // The reason arrives on `onerror` immediately BEFORE `onclose` — that pairing
  // is the only place the text survives, so it is held for one step.
  let lastError: Error | null = null

  inner.onmessage = (message: AnyMessage) => {
    if (isServerNotification(message)) {
      if (message.method === 'notifications/tools/list_changed') {
        handlers.onToolsChanged()
      }
      return
    }
    onmessage?.(message)
  }

  inner.onerror = (error: Error) => {
    lastError = error
    onerror?.(error)
  }

  inner.onclose = () => {
    handlers.onClosed?.(lastError)
    lastError = null
    onclose?.()
  }

  return {
    get onmessage() {
      return onmessage
    },
    set onmessage(handler) {
      onmessage = handler
    },
    get onclose() {
      return onclose
    },
    set onclose(handler) {
      onclose = handler
    },
    get onerror() {
      return onerror
    },
    set onerror(handler) {
      onerror = handler
    },
    get protocolVersion() {
      return inner.protocolVersion
    },
    set protocolVersion(version) {
      inner.protocolVersion = version
    },
  }
}

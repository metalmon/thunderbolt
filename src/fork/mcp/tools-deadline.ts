/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

/**
 * A deadline for `client.tools()`, because the MCP client has none.
 *
 * ⚠ Measured in `@ai-sdk/mcp@1.0.42`, not assumed: `request()` installs no
 * timer, the `timeout` field exists in the type and is ignored by the
 * implementation, and `signal` is read once on arrival with no `abort`
 * listener. A server that never answers leaves the promise pending for the life
 * of the page — which is how a live bridge holding our request behind a human's
 * approval came to render as a green "connected" card with no tools.
 */

/**
 * How long to wait for a tool list before calling it unanswered.
 *
 * ⚠ Chosen against the bridge's own constants rather than picked: its approval
 * request lives 5 minutes (`enroll::DECISION`), after which the bridge refuses
 * — **in words**. Ours must outlast that so the human-readable refusal always
 * wins the race against our own silent expiry; a sentence the operator can act
 * on beats "the request timed out".
 *
 * The floor matters in the other direction: a cold `mcp-1c` start costs about
 * 40 seconds, so anything near that would cut off a legitimate wait.
 */
export const toolsDeadlineMs = 6 * 60_000

/**
 * Run a tool-list fetch under {@link toolsDeadlineMs}.
 *
 * ⚠⚠ Giving up deliberately does **nothing** to the connection. The bridge
 * holds our request until a person approves, and approval may land after we
 * stopped waiting: the real answer then arrives on a live connection and the
 * operator presses Refresh. Closing the client here would turn "approved a
 * minute late" into a dead card, and re-dialling is not an option — the
 * connection survives approval by design, so throwing it away would discard the
 * very request that is about to be answered.
 *
 * The pending request is likewise left registered inside the library: its late
 * response then resolves a promise nobody awaits, which is inert. Answering it
 * ourselves is not — the library deletes a handler once it fires, so a
 * synthetic reply makes the real one arrive as an unknown message id, and that
 * throw lands in the transport's own error path and closes the connection.
 *
 * @param fetchTools Reads the server's tool list; usually `() => client.tools()`.
 * @param deadlineMs Override for tests.
 */
export const toolsWithDeadline = async <T>(fetchTools: () => Promise<T>, deadlineMs = toolsDeadlineMs): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Tool list deadline of ${deadlineMs}ms passed with no answer`)), deadlineMs)
  })
  try {
    return await Promise.race([fetchTools(), expiry])
  } finally {
    clearTimeout(timer)
  }
}

/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

/**
 * What a connection card says, derived from what the connection layer knows.
 *
 * Why this exists: upstream decides the card from the transport alone —
 * `isConnected ? 'connected' : error ? 'disconnected' : 'connecting'`. For a
 * bridge that answers `initialize` immediately and then holds every later
 * message until a human approves, that reads "connected" while the server has
 * given us nothing. The user is shown success and gets no tools, no error and
 * nothing to press.
 *
 * The fix is not a new transport state but a second input: what happened to the
 * tool list. Kept here, pure and testable, so the upstream seam stays one call.
 */

/** How the tool-list request for one server ended, or that it has not. */
export type ToolsOutcome =
  | { state: 'pending' }
  /** Our own deadline fired. The library has none — see the spec's 2.1. */
  | { state: 'timed-out' }
  /** The server refused, with a message worth showing. */
  | { state: 'failed' }
  | { state: 'ready'; count: number }

export type McpServerFacts = {
  /** Only `iroh` has a human gate behind it; everything else answers or fails. */
  type: string
  isConnected: boolean
  /** The dial's own failure, if any — it outranks the tool list. */
  dialError?: Error | null
  tools: ToolsOutcome
}

export type McpServerStatus = 'connected' | 'connecting' | 'disconnected' | 'awaiting-approval' | 'no-answer'

/**
 * Decide the card's state.
 *
 * Order matters and is deliberate: a dial failure outranks everything (there is
 * no connection to describe), then the transport must be up at all, and only
 * then does the tool list get a say.
 *
 * ⚠ The tool list only changes the answer for `iroh`. An ordinary http server
 * exposing prompts but no tools legitimately returns zero, and there is nobody
 * to approve anything — calling that "awaiting approval" would be nonsense.
 *
 * @param facts What the connection layer already holds for one server.
 */
export const mcpServerStatus = (facts: McpServerFacts): McpServerStatus => {
  if (facts.dialError) {
    return 'disconnected'
  }
  if (!facts.isConnected) {
    return 'connecting'
  }
  if (facts.type !== 'iroh') {
    return facts.tools.state === 'pending' ? 'connecting' : 'connected'
  }
  switch (facts.tools.state) {
    case 'pending':
      return 'awaiting-approval'
    case 'timed-out':
      return 'no-answer'
    case 'failed':
      return 'disconnected'
    case 'ready':
      return 'connected'
  }
}

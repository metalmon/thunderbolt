/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { type ToolsOutcome } from './server-status'
import { toolsWithDeadline } from './tools-deadline'

/**
 * One tool-list request per server, instead of one request for all of them.
 *
 * Upstream fetches every connected server's tools in a single query keyed on
 * the whole set. Two consequences, both of which this fork needs gone:
 *
 * - the result says nothing about an individual card — a pending query is
 *   pending for everyone, so "this bridge is waiting for approval" cannot be
 *   told from "some other server is slow";
 * - the key changes whenever the set does, so connecting a second server
 *   re-fetches the first and sends every card back to a blank state.
 *
 * Splitting per server also lets one server's refusal stay that server's
 * problem: upstream swallows it into an empty list, which is how a refusal with
 * a human-readable reason became an indistinguishable "0 tools".
 */

/** The shape `@tanstack/react-query` hands back; narrowed to what is read. */
export type ToolsQueryResult = {
  isPending: boolean
  error: Error | null
  data?: string[]
}

/**
 * Query options for one server's tool list.
 *
 * ⚠ `retry` is off deliberately. The shared client is created with react-query
 * defaults (`retry: 3`), and a deadline that expires would then be attempted
 * three times over — the user would wait some twenty minutes to be told nobody
 * answered. One attempt, one answer.
 *
 * @param id The server row's id — also the query key, so cards stay independent.
 * @param generation Identity tag of the client instance; a reconnect swaps the
 *   client without changing the id, and the stale client's tools must not be served.
 * @param fetchTools Reads the list; `() => client.tools()` in production.
 */
export const toolsQueryOptions = (id: string, generation: number, fetchTools: () => Promise<Record<string, unknown>>) => ({
  queryKey: ['mcp-server-tools', id, generation] as const,
  retry: false as const,
  queryFn: async (): Promise<string[]> => Object.keys(await toolsWithDeadline(fetchTools)),
})

/** Did this rejection come from our own deadline rather than from the server? */
const isDeadline = (error: Error): boolean => error.message.includes('deadline')

/**
 * Translate one query result into the outcome the card reads.
 *
 * The distinction that matters: our deadline passing is not the same as the
 * server refusing. The first means nobody answered and the operator should try
 * again; the second carries a sentence written for a human, and that sentence
 * is the whole value of the exchange.
 */
export const toolsOutcomeOf = (query: ToolsQueryResult): ToolsOutcome => {
  if (query.error) {
    return isDeadline(query.error) ? { state: 'timed-out' } : { state: 'failed' }
  }
  if (query.isPending || !query.data) {
    return { state: 'pending' }
  }
  return { state: 'ready', count: query.data.length }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { toCompilableQuery } from '@powersync/drizzle-driver'
import { useQuery } from '@powersync/tanstack-react-query'
import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'

import { getMcpServerCredentialRows, getRemoteMcpServers, parseMcpCredentialSummary } from '@/dal'
import type { AnyDrizzleDatabase } from '@/db/database-interface'
import type { StoredCredentialType } from '@/lib/mcp-auth/auth-decision'
import type { MCPClient, MCPServerConnection } from '@/lib/mcp-provider'
// Fork: the tool list is per server, carries our own deadline, and keeps a
// refusal instead of flattening it to an empty list. See src/fork/mcp/.
import { toolsOutcomeOf, toolsQueryOptions } from '@/fork/mcp/tools-query'
import type { ToolsOutcome } from '@/fork/mcp/server-status'

type ServerTools = Record<string, string[]>
type CredentialSummary = { type: StoredCredentialType; bearerToken?: string }

/**
 * Monotonic identity tag for an MCP client instance. A successful reconnect
 * (Retry connection, OAuth re-authorize) swaps the client object without
 * changing the server id, so the tools query keys on `id:generation` to detect
 * the swap and refetch — keying on the id set alone would serve the dead
 * client's cached tools. The WeakMap hands every new instance a fresh
 * generation while keeping replaced clients collectable.
 */
const clientGenerations = new WeakMap<MCPClient, number>()
const clientGenerationCounter = { current: 0 }

const clientGenerationOf = (client: MCPClient): number => {
  const existing = clientGenerations.get(client)
  if (existing !== undefined) {
    return existing
  }
  clientGenerationCounter.current += 1
  clientGenerations.set(client, clientGenerationCounter.current)
  return clientGenerationCounter.current
}

/** Loads persisted MCP rows, credential summaries, and live tool names. */
export const useMcpServersData = (db: AnyDrizzleDatabase, connections: MCPServerConnection[]) => {
  const { data: servers = [], isSuccess: areServersReady } = useQuery({
    queryKey: ['mcp-servers'],
    query: toCompilableQuery(getRemoteMcpServers(db)),
  })
  const { data: secrets = [] } = useQuery({
    queryKey: ['mcp-secrets'],
    query: toCompilableQuery(getMcpServerCredentialRows(db)),
  })
  const credentialsById = useMemo(
    () =>
      secrets.reduce<Record<string, CredentialSummary>>((summaries, row) => {
        const credential = parseMcpCredentialSummary(row)
        if (!credential) {
          return summaries
        }
        summaries[row.id] =
          credential.type === 'bearer'
            ? { type: 'bearer', bearerToken: credential.bearerToken }
            : { type: credential.type }
        return summaries
      }, {}),
    [secrets],
  )

  const connectedServers = connections
    .flatMap((server) => (server.isConnected && server.client ? [{ id: server.id, client: server.client }] : []))
    .sort((left, right) => left.id.localeCompare(right.id))

  // Fork: one query per server rather than one for the set — see the imported
  // module for why the shared query hid both the waiting state and the reason.
  const toolQueries = useQueries({
    queries: connectedServers.map(({ id, client }) =>
      toolsQueryOptions(id, clientGenerationOf(client), () => client.tools()),
    ),
  })

  const serverTools: ServerTools = {}
  const toolsById: Record<string, ToolsOutcome> = {}
  // Fork: the refusal text is the whole value of the exchange — the bridge
  // writes it for a person. Upstream swallowed it into an empty list.
  const toolErrors: Record<string, Error> = {}
  connectedServers.forEach(({ id }, index) => {
    const query = toolQueries[index]
    if (!query) {
      return
    }
    serverTools[id] = query.data ?? []
    toolsById[id] = toolsOutcomeOf({ isPending: query.isPending, error: query.error, data: query.data })
    if (query.error) {
      toolErrors[id] = query.error
    }
  })

  return { servers, areServersReady, credentialsById, serverTools, toolsById, toolErrors }
}

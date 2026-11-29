/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import { powersyncTableNames } from '@shared/powersync-tables'
import { AppSchema, drizzleSchema } from './schema'
import { getTableColumns } from 'drizzle-orm'
import { modelsTable, providerConnectionsTable } from '@/db/tables'

/**
 * MCP server config and its credentials are per-device local-only: syncing the server
 * entry without its (local-only) credentials would replicate a non-functional server to
 * other devices. These guards fail if mcp_servers is ever re-added to the synced set.
 */
describe('MCP tables are local-only (not synced)', () => {
  it('are absent from the synced table list', () => {
    expect(powersyncTableNames).not.toContain('mcp_servers')
    expect(powersyncTableNames).not.toContain('mcp_secrets')
  })

  it('are registered as local-only in the PowerSync schema', () => {
    // Local-only entries are { tableDefinition, options: { localOnly: true } };
    // Other entries can also carry options, so check the localOnly flag explicitly.
    const localOnlyOption = (entry: unknown) => (entry as { options?: { localOnly?: boolean } }).options?.localOnly

    expect(localOnlyOption(drizzleSchema.mcp_servers)).toBe(true)
    expect(localOnlyOption(drizzleSchema.mcp_secrets)).toBe(true)
  })
})

it('tracks provider migration metadata without adding it to synced or exported row columns', () => {
  for (const [name, definition] of [
    ['provider_connections', providerConnectionsTable],
    ['models', modelsTable],
  ] as const) {
    const table = AppSchema.tables.find((table) => table.name === name)!
    expect(table.trackMetadata).toBe(true)
    expect(table.columns.map(({ name }) => name)).not.toContain('_metadata')
    expect(Object.values(getTableColumns(definition)).map(({ name }) => name)).not.toContain('_metadata')
  }
  expect(AppSchema.tables.filter(({ trackMetadata }) => trackMetadata).map(({ name }) => name)).toEqual([
    'models',
    'provider_connections',
  ])
})

/**
 * Fork: a local model row means something different on another device — its URL is a
 * loopback or LAN address and its context window is whatever that machine's server
 * loaded. It belongs beside mcp_servers, local-only, exactly as that config does.
 */
describe('local model rows are local-only (not synced)', () => {
  it('are absent from the synced table list', () => {
    expect(powersyncTableNames).not.toContain('local_models')
  })

  it('are registered as local-only in the PowerSync schema', () => {
    const localOnlyOption = (entry: unknown) => (entry as { options?: { localOnly?: boolean } }).options?.localOnly

    expect(localOnlyOption(drizzleSchema.local_models)).toBe(true)
  })

  it('do not join the metadata-tracked set, which is the upload path', () => {
    expect(AppSchema.tables.filter(({ trackMetadata }) => trackMetadata).map(({ name }) => name)).not.toContain(
      'local_models',
    )
  })
})

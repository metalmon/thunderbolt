/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { getTableColumns, isNull } from 'drizzle-orm'
import { getDb } from '@/db/database'
import { localModelsTable, modelsTable } from '@/db/tables'
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from '@/dal/test-utils'
import { allModelRows, localModelOwner } from './local-model-rows'

/**
 * The whole point of the union subquery is that it is aliased with the upstream table's
 * own name, so the forty `modelsTable.<column>` references in `src/dal/models.ts` keep
 * resolving without being touched. These tests pin that, because the day the alias
 * changes nothing fails loudly — the queries just stop seeing local rows.
 */
describe('allModelRows', () => {
  beforeAll(async () => {
    await setupTestDatabase()
  })

  afterAll(async () => {
    await teardownTestDatabase()
  })

  beforeEach(async () => {
    await resetTestDatabase()
  })

  it('aliases the union with the upstream table name, so every column reference resolves', () => {
    const query = getDb().select().from(allModelRows(getDb())).where(isNull(modelsTable.deletedAt))

    expect(query.toSQL().sql).toContain('union all')
    expect(query.toSQL().sql).toContain('"models"."deleted_at" is null')
  })

  it('reads both tables, so a watcher wakes on either', () => {
    const { sql } = getDb().select().from(allModelRows(getDb())).toSQL()

    expect(sql).toContain('from "models"')
    expect(sql).toContain('from "local_models"')
  })

  it('returns rows from both tables', async () => {
    const db = getDb()
    await db.insert(modelsTable).values({ id: 's1', provider: 'openai', name: 'Synced', model: 'gpt-x' })
    await db
      .insert(localModelsTable)
      .values({ id: 'l1', provider: 'lmstudio', name: 'Local', model: 'probe', url: 'http://localhost:1234/v1' })

    const rows = await db.select().from(allModelRows(db))

    expect(rows.map((row) => row.id).sort()).toEqual(['l1', 's1'])
  })

  it('carries the local row’s own values through the union, not a neighbour’s', async () => {
    // the union is positional: a column order mismatch shifts every value by one and
    // still returns a plausible-looking row
    const db = getDb()
    await db.insert(localModelsTable).values({
      id: 'l1',
      provider: 'llamacpp',
      name: 'Local',
      model: 'C:\\models\\x\\y.gguf',
      url: 'http://localhost:8080/v1',
      contextWindow: 262144,
    })

    const [row] = await db.select().from(allModelRows(db))

    expect(row).toMatchObject({
      id: 'l1',
      provider: 'llamacpp',
      model: 'C:\\models\\x\\y.gguf',
      url: 'http://localhost:8080/v1',
      contextWindow: 262144,
    })
  })
})

describe('localModelOwner', () => {
  beforeAll(async () => {
    await setupTestDatabase()
  })

  afterAll(async () => {
    await teardownTestDatabase()
  })

  beforeEach(async () => {
    await resetTestDatabase()
  })

  it('names the table that holds the row', async () => {
    const db = getDb()
    await db.insert(modelsTable).values({ id: 's1', provider: 'openai', model: 'gpt-x' })
    await db.insert(localModelsTable).values({ id: 'l1', provider: 'lmstudio', model: 'probe', url: 'http://x/v1' })

    expect(await localModelOwner(db, 's1')).toBe('models')
    expect(await localModelOwner(db, 'l1')).toBe('local_models')
  })

  it('answers null for a row that is in neither', async () => {
    expect(await localModelOwner(getDb(), 'nope')).toBeNull()
  })
})

describe('the two model tables', () => {
  it('have the same columns in the same order', () => {
    // the union is positional; drifting column lists is the one way this breaks silently
    expect(Object.keys(getTableColumns(localModelsTable))).toEqual(Object.keys(getTableColumns(modelsTable)))
  })
})

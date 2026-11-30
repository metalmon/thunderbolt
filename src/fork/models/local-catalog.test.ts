/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { getDb } from '@/db/database'
import { localModelsTable, modelsTable } from '@/db/tables'
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from '@/dal/test-utils'
import { getModel } from '@/dal/models'
import measured from './fixtures/lmstudio-v1.json'
import type { JsonGet } from './discovery'
import { createLocalDiscovery } from './local-discovery'
import { createLocalModelCatalog, createLocalWindowRefresh } from './local-catalog'

const base = 'http://localhost:1234/v1'
const serving =
  (body: unknown): JsonGet =>
  async () =>
    body
const unreachable: JsonGet = async () => {
  throw new Error('ECONNREFUSED')
}

describe('createLocalModelCatalog', () => {
  it('leaves out embeddings and routers, keeps an unfamiliar type, de-duplicated and sorted', async () => {
    // measured live: four `decision` routers sit in the stand's list beside the chat
    // models, and nothing here can hold a conversation with one. An unfamiliar type is
    // kept, though — the v1 taxonomy has renamed types before, and filtering *to* chat
    // would empty the list after such a rename, in silence
    const catalog = createLocalModelCatalog(createLocalDiscovery(serving(measured)))

    expect((await catalog('lmstudio', base)).map(({ id }) => id)).toEqual([
      'ggml-org/future-thing',
      'qwen/qwen3.5-9b',
      'unsloth/qwen3.5-4b',
      'zai-org/glm-4.7-flash',
    ])
  })

  it('keeps a router out of the picker but still reports it', async () => {
    const discovery = await createLocalDiscovery(serving(measured))('lmstudio', base)

    expect(discovery.models.find(({ id }) => id === 'KimChen/some-decider')?.kind).toBe('router')
  })

  it('names each model as the server names it', async () => {
    const catalog = createLocalModelCatalog(createLocalDiscovery(serving(measured)))
    const listed = await catalog('lmstudio', base)

    expect(listed.find(({ id }) => id === 'qwen/qwen3.5-9b')?.name).toBe('Qwen3.5 9B')
  })

  it('carries tool support only where the server states it', async () => {
    const catalog = createLocalModelCatalog(createLocalDiscovery(serving(measured)))
    const listed = await catalog('lmstudio', base)
    const toolsFor = (id: string) => listed.find((model) => model.id === id)?.supports_tools

    expect(toolsFor('qwen/qwen3.5-9b')).toBe(true)
    expect(toolsFor('unsloth/qwen3.5-4b')).toBe(false)
    expect(toolsFor('ggml-org/future-thing')).toBeUndefined()
  })

  it('offers nothing when the server cannot be reached', async () => {
    const catalog = createLocalModelCatalog(createLocalDiscovery(unreachable))

    expect(await catalog('lmstudio', base)).toEqual([])
  })
})

describe('createLocalWindowRefresh', () => {
  beforeAll(async () => {
    await setupTestDatabase()
  })

  afterAll(async () => {
    await teardownTestDatabase()
  })

  beforeEach(async () => {
    await resetTestDatabase()
  })

  const row = (id: string, model: string, extra: Record<string, unknown> = {}) => ({
    id,
    provider: 'lmstudio' as const,
    name: id,
    model,
    url: base,
    ...extra,
  })

  it('writes the discovered window onto the local row', async () => {
    const db = getDb()
    await db.insert(localModelsTable).values(row('l1', 'zai-org/glm-4.7-flash'))

    await createLocalWindowRefresh(createLocalDiscovery(serving(measured)))(db)

    expect((await getModel(db, 'l1'))?.contextWindow).toBe(131072)
  })

  it('keeps the last discovered window when the endpoint is unreachable', async () => {
    const db = getDb()
    await db.insert(localModelsTable).values(row('l1', 'zai-org/glm-4.7-flash', { contextWindow: 131072 }))

    await createLocalWindowRefresh(createLocalDiscovery(unreachable))(db)

    expect((await getModel(db, 'l1'))?.contextWindow).toBe(131072)
  })

  it('never writes a zero over a known window', async () => {
    // a zero window takes compaction's early return every time: auto-summarisation
    // off, silently, for the whole conversation
    const db = getDb()
    await db.insert(localModelsTable).values(row('l1', 'qwen/qwen3.5-9b', { contextWindow: 262144 }))

    await createLocalWindowRefresh(
      createLocalDiscovery(serving({ models: [{ key: 'qwen/qwen3.5-9b', type: 'llm' }] })),
    )(db)

    expect((await getModel(db, 'l1'))?.contextWindow).toBe(262144)
  })

  it('leaves a soft-deleted row alone', async () => {
    const db = getDb()
    await db
      .insert(localModelsTable)
      .values(row('l1', 'zai-org/glm-4.7-flash', { deletedAt: '2026-11-30T00:00:00.000Z' }))

    await createLocalWindowRefresh(createLocalDiscovery(serving(measured)))(db)

    const [stored] = await db.select().from(localModelsTable)
    expect(stored.contextWindow).toBeNull()
  })

  it('asks each endpoint once however many rows point at it', async () => {
    const db = getDb()
    const calls: string[] = []
    await db
      .insert(localModelsTable)
      .values([row('l1', 'zai-org/glm-4.7-flash'), row('l2', 'qwen/qwen3.5-9b'), row('l3', 'unsloth/qwen3.5-4b')])

    await createLocalWindowRefresh(
      createLocalDiscovery(async (url) => {
        calls.push(url)
        return measured
      }),
    )(db)

    expect(calls).toHaveLength(1)
  })

  it('touches nothing when no local rows exist', async () => {
    const db = getDb()
    const calls: string[] = []
    await db.insert(modelsTable).values({ id: 's1', provider: 'openai', name: 'S', model: 'gpt-x' })

    await createLocalWindowRefresh(
      createLocalDiscovery(async (url) => {
        calls.push(url)
        return measured
      }),
    )(db)

    expect(calls).toEqual([])
  })
})

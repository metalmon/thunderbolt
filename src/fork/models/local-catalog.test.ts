/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { getDb } from '@/db/database'
import { getModel, updateModel } from '@/dal/models'
import { saveProviderConnection } from '@/dal/provider-connections'
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from '@/dal/test-utils'
import { addProviderModels } from '@/providers/models'
import measured from './fixtures/lmstudio-v1.json'
import type { JsonGet } from './discovery'
import { createLocalDiscovery } from './local-discovery'
import { getCachedImageSupport } from '@/ai/image-support'
import { createLocalModelCatalog, createLocalWindowRefresh } from './local-catalog'

const base = 'http://localhost:1234/v1'
const serving =
  (body: unknown): JsonGet =>
  async () =>
    body
const unreachable: JsonGet = async () => {
  throw new Error('ECONNREFUSED')
}

/** One discovery instance — so its cache is shared — reading through this test's getter. */
const withGet = (get: JsonGet) => {
  const discover = createLocalDiscovery()
  return (provider: string, url: string | null | undefined, options: Record<string, unknown> = {}) =>
    discover(provider, url, { ...options, get })
}

describe('createLocalModelCatalog', () => {
  it('leaves out embeddings and routers, keeps an unfamiliar type, de-duplicated and sorted', async () => {
    // measured live: four `decision` routers sit in the stand's list beside the chat
    // models, and nothing here can hold a conversation with one. An unfamiliar type is
    // kept, though — the v1 taxonomy has renamed types before, and filtering *to* chat
    // would empty the list after such a rename, in silence
    const catalog = createLocalModelCatalog(withGet(serving(measured)))

    expect((await catalog('lmstudio', base)).map(({ id }) => id)).toEqual([
      'ggml-org/future-thing',
      'qwen/qwen3.5-9b',
      'unsloth/qwen3.5-4b',
      'zai-org/glm-4.7-flash',
    ])
  })

  it('keeps a router out of the picker but still reports it', async () => {
    const discovery = await withGet(serving(measured))('lmstudio', base)

    expect(discovery.models.find(({ id }) => id === 'KimChen/some-decider')?.kind).toBe('router')
  })

  it('spells out the id when the server names several models the same', async () => {
    // measured on the stand: `qwen/qwen3.5-4b`, `qwen3.5-4b-mtp` and `qwen3.5-4b` are all
    // called "Qwen3.5 4B", and only the first can think. Shown by name alone a user
    // cannot tell which row they added, and reads one model's reasoning control as
    // everyone's
    const sameName = {
      models: [
        { key: 'qwen/qwen3.5-4b', display_name: 'Qwen3.5 4B', type: 'llm' },
        { key: 'qwen3.5-4b-mtp', display_name: 'Qwen3.5 4B', type: 'llm' },
        { key: 'zai-org/glm', display_name: 'GLM', type: 'llm' },
      ],
    }
    const catalog = createLocalModelCatalog(withGet(serving(sameName)))

    // the bare id would be thrown away again: `getModelDisplayName` keeps a catalog name
    // only while it differs from the id, and otherwise humanizes the id back into the
    // same words
    expect((await catalog('lmstudio', base)).map(({ id, name }) => [id, name])).toEqual([
      ['qwen/qwen3.5-4b', 'Qwen3.5 4B (qwen/qwen3.5-4b)'],
      ['qwen3.5-4b-mtp', 'Qwen3.5 4B (qwen3.5-4b-mtp)'],
      ['zai-org/glm', 'GLM'],
    ])
  })

  it('names each model as the server names it', async () => {
    const catalog = createLocalModelCatalog(withGet(serving(measured)))
    const listed = await catalog('lmstudio', base)

    expect(listed.find(({ id }) => id === 'qwen/qwen3.5-9b')?.name).toBe('Qwen3.5 9B')
  })

  it('carries tool support only where the server states it', async () => {
    const catalog = createLocalModelCatalog(withGet(serving(measured)))
    const listed = await catalog('lmstudio', base)
    const toolsFor = (id: string) => listed.find((model) => model.id === id)?.supports_tools

    expect(toolsFor('qwen/qwen3.5-9b')).toBe(true)
    expect(toolsFor('unsloth/qwen3.5-4b')).toBe(false)
    expect(toolsFor('ggml-org/future-thing')).toBeUndefined()
  })

  it('passes an unreachable server up, so the panel can name the reason', async () => {
    // answering "no models found" for a server that is merely unreachable tells the user
    // the feature is broken when the thing to fix is the address
    const catalog = createLocalModelCatalog(withGet(unreachable))

    expect(catalog('lmstudio', base)).rejects.toThrow('ECONNREFUSED')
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

  /** A keyless local connection with one model added through it, as the UI does it. */
  const connectWithModel = async (modelId: string) => {
    const db = getDb()
    const connectionId = await saveProviderConnection(db, {
      provider: 'lmstudio',
      name: 'Stand',
      authMethod: 'api_key',
      url: base,
      credentials: { apiKey: '' },
    })
    const [id] = await addProviderModels(db, connectionId, [{ id: modelId }])
    return id
  }

  /*
   * The pass that makes a local vision model work at all. The verdict goes into upstream's
   * own image-support cache, which is what `getKnownImageSupport` reads — so the agent
   * path finds it without anyone attaching an image by hand, and upstream's detection
   * skips its probe. Recorded BEFORE the window's early returns on purpose: a row whose
   * window is already right would otherwise never get it.
   */
  it('records the image support the server reported, even when the window needs no change', async () => {
    const id = await connectWithModel('sees')
    await updateModel(getDb(), id, { contextWindow: 4096 })
    const seeing = serving({
      models: [{ key: 'sees', type: 'llm', capabilities: { vision: true }, max_context_length: 4096 }],
    })

    await createLocalWindowRefresh(withGet(seeing))(getDb())

    expect(getCachedImageSupport({ provider: 'lmstudio', url: base, model: 'sees', vendor: null })).toBe('supported')
    expect((await getModel(getDb(), id))?.contextWindow).toBe(4096)
  })

  it('records nothing when the server did not say', async () => {
    await connectWithModel('quiet')
    const silent = serving({ models: [{ key: 'quiet', type: 'llm' }] })

    await createLocalWindowRefresh(withGet(silent))(getDb())

    expect(getCachedImageSupport({ provider: 'lmstudio', url: base, model: 'quiet', vendor: null })).toBeUndefined()
  })

  it('writes the discovered window onto a model added through a connection', async () => {
    const id = await connectWithModel('zai-org/glm-4.7-flash')
    // a model saved this way carries no window at all — this pass is the only source
    expect((await getModel(getDb(), id))?.contextWindow).toBeNull()

    await createLocalWindowRefresh(withGet(serving(measured)))(getDb())

    expect((await getModel(getDb(), id))?.contextWindow).toBe(131072)
  })

  it('keeps the last discovered window when the endpoint is unreachable', async () => {
    const id = await connectWithModel('zai-org/glm-4.7-flash')
    await createLocalWindowRefresh(withGet(serving(measured)))(getDb())

    await createLocalWindowRefresh(withGet(unreachable))(getDb())

    expect((await getModel(getDb(), id))?.contextWindow).toBe(131072)
  })

  it('never writes a zero over a known window', async () => {
    // a zero window takes compaction's early return every time: auto-summarisation
    // off, silently, for the whole conversation
    const id = await connectWithModel('qwen/qwen3.5-9b')
    await createLocalWindowRefresh(withGet(serving(measured)))(getDb())

    await createLocalWindowRefresh(withGet(serving({ models: [{ key: 'qwen/qwen3.5-9b', type: 'llm' }] })))(getDb())

    expect((await getModel(getDb(), id))?.contextWindow).toBe(262144)
  })

  it('asks the endpoint once however many models point at it', async () => {
    const db = getDb()
    const connectionId = await saveProviderConnection(db, {
      provider: 'lmstudio',
      name: 'Stand',
      authMethod: 'api_key',
      url: base,
      credentials: { apiKey: '' },
    })
    await addProviderModels(db, connectionId, [
      { id: 'zai-org/glm-4.7-flash' },
      { id: 'qwen/qwen3.5-9b' },
      { id: 'unsloth/qwen3.5-4b' },
    ])
    const calls: string[] = []

    await createLocalWindowRefresh(
      withGet(async (url) => {
        calls.push(url)
        return measured
      }),
    )(db)

    expect(calls).toHaveLength(1)
  })

  it('touches nothing when no local model exists', async () => {
    const calls: string[] = []

    await createLocalWindowRefresh(
      withGet(async (url) => {
        calls.push(url)
        return measured
      }),
    )(getDb())

    expect(calls).toEqual([])
  })
})

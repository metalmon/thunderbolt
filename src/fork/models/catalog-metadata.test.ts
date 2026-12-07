/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { getDb } from '@/db/database'
import { getModel, updateModel } from '@/dal/models'
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from '@/dal/test-utils'
import { saveProviderConnection } from '@/dal/provider-connections'
import { addProviderModels } from '@/providers/models'
import { clearImageSupportCache, getCachedImageSupport } from '@/ai/image-support'
import { applyCatalogMetadata, catalogContextWindow } from './catalog-metadata'

describe('catalogContextWindow', () => {
  it('takes a positive whole number', () => {
    expect(catalogContextWindow({ context_window: 131072 })).toBe(131072)
  })

  /* ⚠ A zero or a non-number is WORSE than nothing. `compaction.ts` reads
   * `if (!(window > 0) || tokens < window * 0.8) return messages`, so a window of 1 or 0
   * does not disable compaction — it makes every turn summarise. Absent is the safe
   * answer; a wrong number is not. */
  it('refuses anything that is not one', () => {
    expect(catalogContextWindow({ context_window: 0 })).toBeUndefined()
    expect(catalogContextWindow({ context_window: -1 })).toBeUndefined()
    expect(catalogContextWindow({ context_window: 1.5 })).toBeUndefined()
    expect(catalogContextWindow({})).toBeUndefined()
    expect(catalogContextWindow({ context_window: Number.NaN })).toBeUndefined()
  })
})

describe('applyCatalogMetadata', () => {
  beforeAll(async () => {
    await setupTestDatabase()
  })
  afterAll(async () => {
    await teardownTestDatabase()
  })
  beforeEach(async () => {
    await resetTestDatabase()
    // The image verdict lives in localStorage, which no database reset touches — without
    // this a verdict recorded by one case answers for the next one.
    clearImageSupportCache()
  })

  /** An OpenRouter connection with one model added through it, as the panel does it. */
  const connectWithModel = async (modelId: string) => {
    const db = getDb()
    const connectionId = await saveProviderConnection(db, {
      provider: 'openrouter',
      name: 'Mine',
      authMethod: 'api_key',
      url: null,
      credentials: { apiKey: 'sk-or-test' },
    })
    const [id] = await addProviderModels(db, connectionId, [{ id: modelId }])
    return id
  }

  /*
   * The whole point. A model added through the panel carries no window at all, and
   * `compaction.ts:306` returns early unless `contextWindow > 0` — so that row never
   * auto-summarises, silently, and a long conversation simply starts failing.
   */
  it('writes the window the catalog published onto a row that has none', async () => {
    const id = await connectWithModel('qwen/qwen4-35b-a3b')

    await applyCatalogMetadata(getDb(), [{ id: 'qwen/qwen4-35b-a3b', context_window: 262144 }])

    expect((await getModel(getDb(), id))?.contextWindow).toBe(262144)
  })

  /* ⚠ `contextWindow` is a SYNCED column. Overwriting a value that is already there would
   * let two devices with different answers push the row back and forth forever. */
  it('leaves a window that is already set alone', async () => {
    const id = await connectWithModel('qwen/qwen4-35b-a3b')
    await updateModel(getDb(), id, { contextWindow: 8192 })

    await applyCatalogMetadata(getDb(), [{ id: 'qwen/qwen4-35b-a3b', context_window: 262144 }])

    expect((await getModel(getDb(), id))?.contextWindow).toBe(8192)
  })

  /*
   * ⚠ The key matters and it fails SILENTLY. The gates in `fetch.ts` read the RAW database
   * row, not the model after `bindModelProvider` replaced `url` with the connection's
   * address — so a verdict written under the bound model's key is written where nothing
   * looks. `[provider, url ?? '', model]`, `image-support.ts:26`.
   */
  it('records image support under the raw row key, where the gates read it', async () => {
    await connectWithModel('qwen/qwen4-35b-a3b')

    await applyCatalogMetadata(getDb(), [{ id: 'qwen/qwen4-35b-a3b', context_window: 262144, supports_images: true }])

    expect(
      getCachedImageSupport({ provider: 'openrouter', url: null, model: 'qwen/qwen4-35b-a3b', vendor: null }),
    ).toBe('supported')
  })

  /*
   * ⚠⚠ Never "unsupported". Two consumers read the answer the other way round —
   * `getKnownImageSupport(model) !== 'unsupported'` (`built-in-adapter.ts:273`,
   * `use-attachment-remediation.ts:67`) — so today an unknown model is treated as able.
   * Writing "no" would flip both, and `supportsImages` is part of the harness signature.
   */
  it('never records a refusal, only a yes', async () => {
    await connectWithModel('text/only')

    await applyCatalogMetadata(getDb(), [{ id: 'text/only', context_window: 4096, supports_images: false }])

    expect(
      getCachedImageSupport({ provider: 'openrouter', url: null, model: 'text/only', vendor: null }),
    ).toBeUndefined()
  })

  it('ignores a catalog that does not mention the row', async () => {
    const id = await connectWithModel('qwen/qwen4-35b-a3b')

    await applyCatalogMetadata(getDb(), [{ id: 'someone/else', context_window: 262144, supports_images: true }])

    expect((await getModel(getDb(), id))?.contextWindow).toBeNull()
    expect(
      getCachedImageSupport({ provider: 'openrouter', url: null, model: 'qwen/qwen4-35b-a3b', vendor: null }),
    ).toBeUndefined()
  })
})

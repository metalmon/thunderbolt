/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import type { AnyDrizzleDatabase } from '@/db/database-interface'
import { getAllModels, updateModel } from '@/dal/models'
import type { AvailableModel } from '@/settings/models/model-catalog'
import { setCachedImageSupport } from '@/ai/image-support'

/**
 * Providers whose model catalog publishes the metadata read here.
 *
 * Only OpenRouter today, and the narrowness is the point: `openai`, `custom` and `otari`
 * do not report a window in `/models`, and `anthropic` and `tinfoil` are fetched by their
 * own branches, which have no such field either. Writing "OpenAI-compatible" here would
 * promise more than the catalogs deliver.
 */
export const providersWithCatalogMetadata: ReadonlySet<string> = new Set(['openrouter'])

/**
 * The window a catalog row declares, when it declares a usable one.
 *
 * ⚠ A zero, a fraction or a missing value must come back undefined, not get written.
 * `shared/agent-core/compaction.ts` reads
 * `if (!(window > 0) || tokens < window * 0.8) return messages` — so a window of 0 leaves
 * compaction off exactly as `null` does, while a window of 1 makes EVERY turn summarise.
 * Absent is a safe answer; a wrong number is not.
 *
 * @param entry A row from the provider's catalog.
 */
export const catalogContextWindow = (entry: Pick<AvailableModel, 'context_window'>): number | undefined =>
  typeof entry.context_window === 'number' && Number.isInteger(entry.context_window) && entry.context_window > 0
    ? entry.context_window
    : undefined

/**
 * Carry what the catalog already said onto the model rows it describes.
 *
 * Why this exists: a model added through a provider connection carries no window at all,
 * and a row with no window never auto-summarises — silently, with no error anywhere —
 * until a long conversation starts failing against the provider. The answer was in the
 * catalog response the whole time; nothing read it. Same shape as the local pass in
 * `local-catalog.ts`, which solved this for inference servers.
 *
 * Deliberately takes a catalog the caller already has rather than fetching one: the
 * places that create model rows have just listed the provider's models, so this costs no
 * request at all.
 *
 * Three rules, each with a failure behind it:
 *
 * - A window already on the row is LEFT ALONE. `contextWindow` is a synced column, so
 *   overwriting it would let two devices with different catalog answers push the row back
 *   and forth forever.
 * - `isSystem` rows are skipped. `hashModel` includes `contextWindow`, so writing one
 *   would make reconcile treat a shipped row as edited by the user.
 * - Image support is recorded only as a YES. Two consumers read the answer the other way
 *   round — `getKnownImageSupport(model) !== 'unsupported'` (`acp/built-in-adapter.ts`,
 *   `use-attachment-remediation.ts`) — so a recorded "no" would flip both.
 *
 * ⚠ The image verdict goes in under the RAW row's key. The gates in `src/ai/fetch.ts`
 * read the row straight from the database, not the model after `bindModelProvider` has
 * replaced `url` with the connection's address, and the cache key is
 * `[provider, url ?? '', model]`. Written under the bound model's key it would land where
 * nothing looks — and nothing would say so.
 *
 * @param db The app database.
 * @param catalog Rows as the provider's catalog returned them.
 */
export const applyCatalogMetadata = async (db: AnyDrizzleDatabase, catalog: AvailableModel[]): Promise<void> => {
  if (catalog.length === 0) {
    return
  }
  const byId = new Map(catalog.map((entry) => [entry.id, entry]))
  const rows = await getAllModels(db)

  for (const row of rows) {
    // Narrowed one row at a time rather than in the filter above: both columns are
    // nullable, and the loop needs them as strings.
    if (!row.model || !row.provider || row.isSystem === 1 || !providersWithCatalogMetadata.has(row.provider)) {
      continue
    }
    const entry = byId.get(row.model)
    if (!entry) {
      continue
    }
    if (entry.supports_images === true) {
      // `vendor` belongs to upstream's key type and is only ever read for the managed
      // provider; a connection row carries whatever it carries.
      setCachedImageSupport({ provider: row.provider, url: row.url, model: row.model, vendor: row.vendor }, 'supported')
    }
    const window = catalogContextWindow(entry)
    if (window === undefined || row.contextWindow) {
      continue
    }
    await updateModel(db, row.id, { contextWindow: window })
  }
}

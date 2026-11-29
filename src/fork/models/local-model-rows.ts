/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import type { AnyDrizzleDatabase } from '@/db/database-interface'
import { localModelsTable, modelsTable } from '@/db/tables'
import { eq } from 'drizzle-orm'
import { unionAll } from 'drizzle-orm/sqlite-core'

/** Which of the two model tables holds a row. */
export type ModelRowOwner = 'models' | 'local_models'

/**
 * Both model tables as one source, aliased with the synced table's own name.
 *
 * That alias is the whole trick. Drizzle renders `modelsTable.deletedAt` as
 * `"models"."deleted_at"` — the table's name, never a generated alias — so a subquery
 * aliased `models` satisfies every one of the ~40 `modelsTable.<column>` references in
 * `src/dal/models.ts` without touching one of them. Both tables appear in the SQL, so a
 * PowerSync watcher on either wakes the same queries. The alternative, merging two
 * queries in JS, would quietly break reactivity: those builders are consumed through
 * `toCompilableQuery`.
 *
 * The union is positional — `modelColumns()` in `@/db/tables` is shared between the two
 * tables for exactly that reason, and a test pins the column lists as equal.
 */
export const allModelRows = (db: AnyDrizzleDatabase) =>
  unionAll(db.select().from(modelsTable), db.select().from(localModelsTable)).as('models')

/** Names the table that holds this model, so a write lands where the row actually is. */
export const localModelOwner = async (db: AnyDrizzleDatabase, id: string): Promise<ModelRowOwner | null> => {
  const local = await db.select({ id: localModelsTable.id }).from(localModelsTable).where(eq(localModelsTable.id, id))
  if (local.length > 0) {
    return 'local_models'
  }
  const synced = await db.select({ id: modelsTable.id }).from(modelsTable).where(eq(modelsTable.id, id))
  return synced.length > 0 ? 'models' : null
}

/**
 * The table object for a write, chosen by where the row lives. A row in neither table
 * answers with the synced one, so a write to a missing id stays the no-op it was.
 */
export const modelTableFor = (owner: ModelRowOwner | null) =>
  owner === 'local_models' ? localModelsTable : modelsTable

/** Providers whose models are served by a server on this machine or its network. */
export const localModelProviders = ['llamacpp', 'lmstudio'] as const

export type LocalModelProvider = (typeof localModelProviders)[number]

/** A type predicate, so an early return narrows the provider union for the code below it. */
export const isLocalModelProvider = (provider: string | null | undefined): provider is LocalModelProvider =>
  localModelProviders.includes(provider as LocalModelProvider)

/** Where a newly created model belongs, by its provider. */
export const modelTableForProvider = (provider: string | null | undefined) =>
  isLocalModelProvider(provider) ? localModelsTable : modelsTable

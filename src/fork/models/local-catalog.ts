/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { and, eq, isNull } from 'drizzle-orm'
import type { AnyDrizzleDatabase } from '@/db/database-interface'
import { localModelsTable } from '@/db/tables'
import type { AvailableModel } from '@/settings/models/model-catalog'
import type { Discovery } from './discovery'
import { discoverLocalEndpoint } from './local-discovery'
import { isLocalModelProvider } from './local-model-rows'

type Discover = (provider: string, baseUrl: string | null | undefined) => Promise<Discovery>

/**
 * The add-model picker's list for a local server, named as the server names them.
 *
 * Left out: what the server positively calls an embedding, and what it calls a router
 * (`decision` — measured live, four of them sit in the stand's list beside the chat
 * models). Nothing here can hold a conversation with either.
 *
 * A type we do not recognise is kept. Filtering *to* `chat` would read better, but the
 * v1 taxonomy already renamed types once between versions (`embeddings` to `embedding`,
 * one model `vlm` to `llm`), and under that rule a rename empties the whole list with no
 * error anywhere — a broken feature, where an unfamiliar row is a cosmetic one.
 */
export const createLocalModelCatalog =
  (discover: Discover) =>
  async (provider: string, baseUrl: string | null | undefined): Promise<AvailableModel[]> => {
    const discovery = await discover(provider, baseUrl)
    return discovery.models
      .filter(({ kind }) => kind !== 'embedding' && kind !== 'router')
      .map(({ id, displayName }) => {
        const tools = discovery.tools(id)
        return {
          id,
          name: displayName,
          // undefined, not false: "the server did not say" is not "cannot use tools"
          supports_tools: tools === 'unknown' ? undefined : tools,
        }
      })
      .sort((left, right) => left.id.localeCompare(right.id))
  }

/**
 * What a freshly added local model should carry beyond what the form collects.
 *
 * The window is asked, never typed. Pinning one costs an 8x throughput collapse on
 * `llama-server` (`--fit` against `-c`, measured in dev1C), so the server's live value is
 * the only honest number — and the form must not offer a box for it.
 */
export const createLocalModelExtras =
  (discover: Discover) =>
  async (
    provider: string,
    baseUrl: string | null | undefined,
    modelId: string,
  ): Promise<{ contextWindow?: number }> => {
    if (!isLocalModelProvider(provider)) {
      return {}
    }
    const window = (await discover(provider, baseUrl)).contextWindow(modelId)
    return window === 'unknown' ? {} : { contextWindow: window }
  }

/**
 * Re-reads every local endpoint and writes back the window its models are actually
 * running with.
 *
 * This is the whole point of the feature. `shared/agent-core/compaction.ts` returns early
 * unless `contextWindow > 0`, so a row with no window never auto-summarises — silently,
 * with no error anywhere — and a long conversation simply starts failing. A window that
 * cannot be read is therefore left exactly as it was: a stale number is a working budget,
 * a missing one is none at all.
 */
export const createLocalWindowRefresh =
  (discover: Discover) =>
  async (db: AnyDrizzleDatabase): Promise<void> => {
    const rows = await db
      .select({
        id: localModelsTable.id,
        provider: localModelsTable.provider,
        model: localModelsTable.model,
        url: localModelsTable.url,
        contextWindow: localModelsTable.contextWindow,
      })
      .from(localModelsTable)
      .where(isNull(localModelsTable.deletedAt))

    for (const row of rows) {
      if (!row.provider || !row.model) {
        continue
      }
      // Endpoints are cached inside `discover`, so several rows on one server cost one call.
      const window = (await discover(row.provider, row.url)).contextWindow(row.model)
      if (window === 'unknown' || window === row.contextWindow) {
        continue
      }
      await db
        .update(localModelsTable)
        .set({ contextWindow: window })
        .where(and(eq(localModelsTable.id, row.id), isNull(localModelsTable.deletedAt)))
    }
  }

/** The app's own instances, sharing one discovery cache with the reasoning selector. */
export const localModelCatalog = createLocalModelCatalog(discoverLocalEndpoint)
export const localModelExtras = createLocalModelExtras(discoverLocalEndpoint)
export const refreshLocalModelWindows = createLocalWindowRefresh(discoverLocalEndpoint)

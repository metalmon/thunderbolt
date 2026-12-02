/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import type { AnyDrizzleDatabase } from '@/db/database-interface'
import { getAllModels, updateModel } from '@/dal/models'
import type { AvailableModel } from '@/settings/models/model-catalog'
import { setCachedImageSupport } from '@/ai/image-support'
import type { Discovery } from './discovery'
import { discoverLocalEndpoint, type DiscoverOptions } from './local-discovery'
import { isLocalModelProvider } from './local-providers'

type Discover = (provider: string, baseUrl: string | null | undefined, options?: DiscoverOptions) => Promise<Discovery>

/**
 * The model picker's list for a local server, named as the server names them.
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
  async (
    provider: string,
    baseUrl: string | null | undefined,
    options?: DiscoverOptions,
  ): Promise<AvailableModel[]> => {
    const discovery = await discover(provider, baseUrl, options)
    const offered = discovery.models.filter(({ kind }) => kind !== 'embedding' && kind !== 'router')
    // Measured: one LM Studio server offers `qwen/qwen3.5-4b`, `qwen3.5-4b-mtp` and
    // `qwen3.5-4b`, all three named "Qwen3.5 4B" — and only the first can think. Shown by
    // name alone they are indistinguishable, so a user cannot tell which row they added
    // and reasonably reads the reasoning control on one as a control on all of them.
    const ambiguous = new Set(
      offered
        .map(({ displayName }) => displayName)
        .filter((name, index, all) => name !== undefined && all.indexOf(name) !== index),
    )
    return offered
      .map(({ id, displayName }) => {
        const tools = discovery.tools(id)
        return {
          id,
          // The id alone would be thrown away: `getModelDisplayName` keeps a catalog name
          // only while it differs from the id, and otherwise humanizes the id — turning
          // both `qwen/qwen3.5-4b` and `qwen3.5-4b` into "Qwen 3.5 4 B" again.
          name: displayName === undefined ? id : ambiguous.has(displayName) ? `${displayName} (${id})` : displayName,
          // undefined, not false: "the server did not say" is not "cannot use tools"
          supports_tools: tools === 'unknown' ? undefined : tools,
        }
      })
      .sort((left, right) => left.id.localeCompare(right.id))
  }

/**
 * Re-reads every local endpoint and writes back the window its models are running with.
 *
 * This is the whole point of the feature. `shared/agent-core/compaction.ts` returns early
 * unless `contextWindow > 0`, so a model row with no window never auto-summarises —
 * silently, with no error anywhere — and a long conversation simply starts failing. A
 * model added through a provider connection carries no window at all, so without this
 * pass every local model would be in exactly that state.
 *
 * A window that cannot be read is left exactly as it was: a stale number is a working
 * budget, a missing one is none at all. The address comes from `getAllModels`, which
 * already resolves it from the model's connection.
 */
export const createLocalWindowRefresh =
  (discover: Discover) =>
  async (db: AnyDrizzleDatabase): Promise<void> => {
    const rows = (await getAllModels(db)).filter((model) => isLocalModelProvider(model.provider))

    for (const row of rows) {
      if (!row.model || !row.provider) {
        continue
      }
      // Endpoints are cached inside `discover`, so several models on one server cost one
      // call. An unreachable one rejects, and a stale window is better than none, so the
      // row is left exactly as it is.
      let discovery: Discovery
      try {
        discovery = await discover(row.provider, row.url, { apiKey: row.apiKey })
      } catch (error) {
        console.warn(`Could not read the context window from ${row.provider} at ${row.url}`, error)
        continue
      }
      /*
       * Image support is recorded BEFORE the window's early returns, or a row whose window
       * is already right would never get it.
       *
       * It goes into upstream's own cache rather than onto the row: that cache is what
       * `getKnownImageSupport` reads, so both the composer and the agent path see it, and
       * upstream's detection then skips its probe entirely. The engines answer outright —
       * llama.cpp in `/props` as `modalities.vision`, LM Studio per model as
       * `capabilities.vision` — so there is nothing to measure and nothing for an operator
       * to declare. Before this, a local vision model resolved to "not declared" and the
       * agent was handed a note about a page instead of the page.
       */
      const images = discovery.images(row.model)
      if (images !== 'unknown') {
        // `vendor` is part of upstream's key type and only ever read for the managed
        // provider; a local row carries whatever it carries.
        setCachedImageSupport({ provider: row.provider, url: row.url, model: row.model, vendor: row.vendor }, images)
      }
      const window = discovery.contextWindow(row.model)
      if (window === 'unknown' || window === row.contextWindow) {
        continue
      }
      await updateModel(db, row.id, { contextWindow: window })
    }
  }

/** The app's own instances, sharing one discovery cache with the reasoning selector. */
export const localModelCatalog = createLocalModelCatalog(discoverLocalEndpoint)
export const refreshLocalModelWindows = createLocalWindowRefresh(discoverLocalEndpoint)

/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * The context window a deployment's own endpoint reports, so the operator does not have
 * to type a number.
 *
 * The backend cannot reach a client's `localhost`, but it can reach what the deployment
 * serves — a perimeter gateway, or a `llama-server` on the same network. Where a catalog
 * row names such an endpoint, we ask it the way the client would and ship the answer in
 * `/config`.
 *
 * Why this is worth doing rather than demanding a number: a stated window is a promise
 * about a server the operator does not control minute to minute. Get it too high and the
 * compaction budget overshoots and the turn fails; too low and the model is throttled for
 * no reason. And pinning the window on `llama-server` itself costs an eightfold collapse
 * in generation speed (`--fit` against `-c`, measured in dev1C), so the honest number
 * only exists at the endpoint.
 *
 * Three rules, all of them from the spec's decision 6:
 *
 * - **A stated window wins.** An operator who typed one may be pinning deliberately, so a
 *   row that already has a number is never probed and never overwritten.
 * - **An unreachable endpoint contributes nothing and fails nothing.** `/config` is served
 *   regardless; the row keeps whatever it had.
 * - **At most one probe per endpoint per five minutes.** `/config` is unauthenticated, so
 *   without a cache any caller could turn one request into an outbound flood — the same
 *   reason the catalog itself is parsed at route construction rather than per request.
 */

import type { SharedModel } from '@shared/defaults/models'

/** Fetches an endpoint and parses the body as JSON. Rejects on a transport failure. */
export type WindowProbe = (url: string) => Promise<unknown>

/** Discovered windows, keyed `${baseUrl}|${model}`. */
export type DiscoveredWindows = ReadonlyMap<string, number>

const cacheMs = 300_000

const positiveInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined

/**
 * Read `data[].id` and its window.
 *
 * `context_length` is what the OpenAI-compatible catalogs report; `max_context_length` is
 * LM Studio's own spelling, and a gateway may proxy either. A body that is not this shape
 * at all — a reverse proxy's HTML, an error envelope — yields nothing rather than throwing
 * inside a `/config` request.
 */
const readWindows = (body: unknown): Map<string, number> => {
  const found = new Map<string, number>()
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return found
  }
  const listed = (body as { data?: unknown }).data
  if (!Array.isArray(listed)) {
    return found
  }
  for (const entry of listed) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const { id, context_length: contextLength, max_context_length: maxContextLength } = entry as Record<string, unknown>
    const window = positiveInt(contextLength) ?? positiveInt(maxContextLength)
    if (typeof id === 'string' && id !== '' && window !== undefined) {
      found.set(id, window)
    }
  }
  return found
}

const fetchJson: WindowProbe = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  return response.json()
}

/**
 * A discovery function with its own five-minute cache, one entry per endpoint.
 *
 * Returns an empty map rather than throwing: every endpoint is isolated, so one gateway
 * that is down cannot take the windows of the others with it.
 */
export const createWindowDiscovery = (probe: WindowProbe = fetchJson) => {
  const cache = new Map<string, { expires: number; windows: Promise<Map<string, number>> }>()

  const forEndpoint = (baseUrl: string): Promise<Map<string, number>> => {
    const cached = cache.get(baseUrl)
    if (cached && cached.expires > Date.now()) {
      return cached.windows
    }
    const windows = (async () => {
      try {
        return readWindows(await probe(`${baseUrl}/models`))
      } catch (error) {
        console.warn(
          `[models] Could not read context windows from ${baseUrl}: ${error instanceof Error ? error.message : error}`,
        )
        cache.delete(baseUrl)
        return new Map<string, number>()
      }
    })()
    // Infinity until it settles, so concurrent requests share one probe rather than
    // racing to start several.
    cache.set(baseUrl, { expires: Infinity, windows })
    void windows.then(() => {
      const current = cache.get(baseUrl)
      if (current?.windows === windows) {
        current.expires = Date.now() + cacheMs
      }
    })
    return windows
  }

  return async (rows: readonly SharedModel[]): Promise<DiscoveredWindows> => {
    const endpoints = [
      ...new Set(rows.filter((row) => row.url && row.contextWindow === null).map((row) => row.url as string)),
    ]
    const discovered = new Map<string, number>()
    await Promise.all(
      endpoints.map(async (baseUrl) => {
        for (const [model, window] of await forEndpoint(baseUrl)) {
          discovered.set(`${baseUrl}|${model}`, window)
        }
      }),
    )
    return discovered
  }
}

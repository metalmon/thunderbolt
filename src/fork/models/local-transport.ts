/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { http } from '@/lib/http'
import { fetch as appFetch } from '@/lib/fetch'
import type { FetchFn } from '@/lib/proxy-fetch'
import type { Model } from '@/types'
import type { JsonGet } from './discovery'

/**
 * Reads a local server through the same transport chat uses to talk to it.
 *
 * This is not a detail. `resolveOpenAiCompatConnection` is what decides between going
 * out device-direct and going through the proxy, and a bare `fetch` from the webview
 * gets neither: a cross-origin `http://` address is then subject to CORS and the page's
 * `connect-src`, so discovery answers "no models" for a server that is running perfectly
 * well. Upstream's own catalog branch passes `connection.fetch` for exactly this reason.
 */
export const localEndpointGet = (
  provider: Model['provider'],
  url: string,
  getProxyFetch: () => FetchFn = () => appFetch,
  apiKey?: string | null,
): JsonGet => {
  return async (target: string) => {
    // Imported here rather than at the top: `@/ai/fetch` reaches the reasoning selector,
    // which reaches this module, and at module scope that cycle leaves half the graph
    // without its exports — bun reports it as "Export named ... not found" in files that
    // have nothing to do with either end.
    const { resolveOpenAiCompatConnection } = await import('@/ai/fetch')
    const connection = resolveOpenAiCompatConnection({ provider, apiKey: apiKey ?? null, url }, getProxyFetch)
    return http
      .get(target, {
        fetch: connection?.fetch,
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(10_000),
      })
      .json()
  }
}

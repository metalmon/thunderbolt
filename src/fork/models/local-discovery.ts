/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { http } from '@/lib/http'
import { createReasoningCatalogLoader } from '@shared/reasoning-effort-catalog'
import { emptyDiscovery, type Discovery, type JsonGet } from './discovery'
import { isLocalModelProvider } from './local-model-rows'
import { discoverLlamaCpp } from './llamacpp-adapter'
import { discoverLmStudio } from './lmstudio-adapter'

const discoverers = { llamacpp: discoverLlamaCpp, lmstudio: discoverLmStudio } as const

/** A reachable address, or undefined — a row may carry a blank or a half-typed URL. */
const usableUrl = (baseUrl: string | null | undefined): string | undefined => {
  if (!baseUrl) {
    return undefined
  }
  try {
    new URL(baseUrl)
    return baseUrl
  } catch {
    return undefined
  }
}

/**
 * Discovery against one local endpoint, cached per endpoint.
 *
 * Caching matters more here than for a hosted catalog: every model row on a server shares
 * one `/props`, and the selector asks per row. `createReasoningCatalogLoader` is upstream's
 * own helper — five minutes, one shared in-flight request, and the previous answer kept
 * through a refresh outage, which is exactly the behaviour a laptop that sleeps wants.
 */
export const createLocalDiscovery = (get: JsonGet) => {
  const loaders = new Map<string, () => Promise<Discovery>>()

  return async (provider: string, baseUrl: string | null | undefined): Promise<Discovery> => {
    const url = usableUrl(baseUrl)
    if (!isLocalModelProvider(provider) || !url) {
      return emptyDiscovery
    }
    const key = `${provider}|${url}`
    const loader =
      loaders.get(key) ??
      createReasoningCatalogLoader(`${provider} at ${url}`, () => discoverers[provider](url, get))
    loaders.set(key, loader)
    return loader()
  }
}

/** The app's own instance. One cache per session, shared by the selector and the catalog. */
export const discoverLocalEndpoint = createLocalDiscovery(async (url) =>
  http.get(url, { signal: AbortSignal.timeout(10_000) }).json(),
)

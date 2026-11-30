/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import type { FetchFn } from '@/lib/proxy-fetch'
import type { Model } from '@/types'
import { createReasoningCatalogLoader } from '@shared/reasoning-effort-catalog'
import { emptyDiscovery, type Discovery, type JsonGet } from './discovery'
import { isLocalModelProvider } from './local-providers'
import { localEndpointGet } from './local-transport'
import { discoverLlamaCpp } from './llamacpp-adapter'
import { discoverLmStudio } from './lmstudio-adapter'

const discoverers = { llamacpp: discoverLlamaCpp, lmstudio: discoverLmStudio } as const

export type DiscoverOptions = {
  /** Injected by tests. Otherwise the endpoint is read through chat's own transport. */
  get?: JsonGet
  apiKey?: string | null
  getProxyFetch?: () => FetchFn
}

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
 * Caching matters more here than for a hosted catalog: every model on a server shares one
 * `/props`, and the selector asks per model. `createReasoningCatalogLoader` is upstream's
 * own helper — five minutes, one shared in-flight request, and the previous answer kept
 * through a refresh outage, which is what a laptop that sleeps wants.
 *
 * **An unreachable endpoint rejects; it does not resolve to an empty list.** Resolving
 * would cache the failure as a successful "no models" for five minutes and show the user
 * "no models found" for a server that is merely unreachable — two lies for the price of
 * one. The catalog lets the rejection through so the UI can name the reason; the window
 * refresh catches it and leaves the stored value alone.
 */
export const createLocalDiscovery = () => {
  const loaders = new Map<string, () => Promise<Discovery>>()

  return async (
    provider: Model['provider'] | string,
    baseUrl: string | null | undefined,
    options: DiscoverOptions = {},
  ): Promise<Discovery> => {
    const url = usableUrl(baseUrl)
    if (!isLocalModelProvider(provider) || !url) {
      return emptyDiscovery
    }
    const key = `${provider}|${url}|${options.apiKey ?? ''}`
    const get = options.get ?? localEndpointGet(provider, url, options.getProxyFetch, options.apiKey)
    const loader =
      loaders.get(key) ?? createReasoningCatalogLoader(`${provider} at ${url}`, () => discoverers[provider](url, get))
    loaders.set(key, loader)
    return loader()
  }
}

/** The app's own instance. One cache per session, shared by the picker and the selector. */
export const discoverLocalEndpoint = createLocalDiscovery()

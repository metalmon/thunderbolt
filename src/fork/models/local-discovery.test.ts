/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import measured from './fixtures/lmstudio-v1.json'
import upstreamModels from './fixtures/llamacpp-models-upstream.json'
import upstreamProps from './fixtures/llamacpp-props-upstream.json'
import type { JsonGet } from './discovery'
import { createLocalDiscovery } from './local-discovery'

const counting = (): { get: JsonGet; calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    get: async (url) => {
      calls.push(url)
      return url.includes('/api/v1/models') ? measured : url.includes('/props') ? upstreamProps : upstreamModels
    },
  }
}

/** One discovery instance — so its cache is shared — reading through this test's getter. */
const withGet = (get: JsonGet) => {
  const discover = createLocalDiscovery()
  return (provider: string, url: string | null | undefined, options: Record<string, unknown> = {}) =>
    discover(provider, url, { ...options, get })
}

describe('createLocalDiscovery', () => {
  it('reads an LM Studio endpoint', async () => {
    const { get } = counting()
    const discovery = await withGet(get)('lmstudio', 'http://localhost:1234/v1')

    expect(discovery.contextWindow('zai-org/glm-4.7-flash')).toBe(131072)
  })

  it('reads a llama.cpp endpoint', async () => {
    const { get } = counting()
    const discovery = await withGet(get)('llamacpp', 'http://localhost:8080/v1')

    expect(discovery.models.map(({ id }) => id)).toEqual(['probe-upstream'])
  })

  it('asks a given endpoint once, however many models ask about it', async () => {
    const { get, calls } = counting()
    const discover = withGet(get)

    await Promise.all([
      discover('lmstudio', 'http://localhost:1234/v1'),
      discover('lmstudio', 'http://localhost:1234/v1'),
    ])
    await discover('lmstudio', 'http://localhost:1234/v1')

    expect(calls).toHaveLength(1)
  })

  it('keeps endpoints apart', async () => {
    const { get, calls } = counting()
    const discover = withGet(get)

    await discover('lmstudio', 'http://localhost:1234/v1')
    await discover('lmstudio', 'http://box.lan:1234/v1')

    expect(calls).toHaveLength(2)
  })

  it('asks nothing at all for a provider that is not a local server', async () => {
    const { get, calls } = counting()
    const discovery = await withGet(get)('openai', 'https://api.openai.com/v1')

    expect(discovery.models).toEqual([])
    expect(calls).toEqual([])
  })

  it('asks nothing when the model row carries no endpoint', async () => {
    const { get, calls } = counting()
    const discovery = await withGet(get)('lmstudio', null)

    expect(discovery.models).toEqual([])
    expect(calls).toEqual([])
  })

  it('answers unknown rather than throwing on an unusable endpoint', async () => {
    const { get, calls } = counting()
    const discovery = await withGet(get)('lmstudio', 'not a url')

    expect(discovery.models).toEqual([])
    expect(calls).toEqual([])
  })
})

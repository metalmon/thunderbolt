/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import type { FetchFn } from '@/lib/proxy-fetch'
import { localEndpointGet } from './local-transport'

/**
 * Discovery once read endpoints with a bare `http.get`, which falls back to
 * `globalThis.fetch` — the webview's own, subject to CORS and the page's `connect-src`.
 * Every probe failed and the panel reported "no models found" for a server that was
 * answering perfectly well. These pin the transport so that cannot return.
 */
const recording = () => {
  const calls: string[] = []
  const fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      // the http client hands the transport a Request, not a bare URL
      calls.push(input instanceof Request ? input.url : String(input))
      return new Response('{"models":[]}', { headers: { 'content-type': 'application/json' } })
    },
    { preconnect: async () => false },
  ) as unknown as FetchFn
  return { calls, fetch }
}

describe('localEndpointGet', () => {
  it('sends a network address through the transport it is given, never the webview default', async () => {
    const { calls, fetch } = recording()

    await localEndpointGet(
      'lmstudio',
      'http://192.168.88.241:1234/v1',
      () => fetch,
    )('http://192.168.88.241:1234/api/v1/models')

    expect(calls).toEqual(['http://192.168.88.241:1234/api/v1/models'])
  })

  it('keeps a loopback address off the proxy transport, as chat does', async () => {
    // loopback is device-direct in `resolveOpenAiCompatConnection`; routing it through
    // the proxy would send a local address to a server that cannot reach it
    const { calls, fetch } = recording()

    await localEndpointGet(
      'lmstudio',
      'http://localhost:1234/v1',
      () => fetch,
    )('http://localhost:1234/api/v1/models').catch(() => undefined)

    expect(calls).toEqual([])
  })

  it('carries a configured key, and sends no header without one', async () => {
    const seen: (string | null)[] = []
    const fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = input instanceof Request ? input.headers : new Headers(init?.headers)
        seen.push(headers.get('authorization'))
        return new Response('{}', { headers: { 'content-type': 'application/json' } })
      },
      { preconnect: async () => false },
    ) as unknown as FetchFn
    const base = 'http://192.168.88.241:1234/v1'

    await localEndpointGet('lmstudio', base, () => fetch, 'token-from-the-stand')(`${base}/models`)
    await localEndpointGet('lmstudio', base, () => fetch)(`${base}/models`)

    expect(seen).toEqual(['Bearer token-from-the-stand', null])
  })
})

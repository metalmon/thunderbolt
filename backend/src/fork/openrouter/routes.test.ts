/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ConsoleSpies } from '@/test-utils/console-spies'
import { setupConsoleSpy } from '@/test-utils/console-spies'
import { mockAuth, mockAuthUnauthenticated } from '@/test-utils/mock-auth'
import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { Elysia } from 'elysia'
import { createOpenrouterRoutes } from './routes'

const baseUrl = 'https://openrouter.ai/api/v1'

const ok = (body = 'ok') => new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } })
const status = (code: number) => new Response(String(code), { status: code })
const drain = async (res: Response) => {
  if (res.body) await res.arrayBuffer()
  return res
}

describe('createOpenrouterRoutes', () => {
  let mockFetch: ReturnType<typeof mock>
  let consoleSpies: ConsoleSpies

  beforeAll(() => {
    consoleSpies = setupConsoleSpy()
    mockFetch = mock(() => Promise.resolve(ok()))
  })
  afterAll(() => consoleSpies.restore())
  beforeEach(() => {
    mockFetch.mockReset()
    mockFetch.mockImplementation(() => Promise.resolve(ok()))
    consoleSpies.error.mockClear()
  })

  const build = (
    o: {
      apiKeys?: string[]
      freeRpm?: number
      now?: () => number
      auth?: typeof mockAuth
      streamUsage?: boolean
    } = {},
  ) =>
    new Elysia().use(
      createOpenrouterRoutes({
        auth: o.auth ?? mockAuth,
        fetchFn: mockFetch as unknown as typeof fetch,
        apiKeys: o.apiKeys ?? ['k1'],
        baseUrl,
        freeRpm: o.freeRpm ?? 1000,
        now: o.now,
        streamUsage: o.streamUsage,
      }),
    )

  const post = (app: ReturnType<typeof build>) =>
    app.handle(
      new Request('http://localhost/openrouter/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'x', messages: [] }),
      }),
    )

  it('returns 503 when no keys are configured', async () => {
    const res = await post(build({ apiKeys: [] }))
    expect(res.status).toBe(503)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('returns 401 when unauthenticated', async () => {
    const res = await drain(await post(build({ auth: mockAuthUnauthenticated })))
    expect(res.status).toBe(401)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('returns 405 for disallowed methods', async () => {
    const app = build()
    const res = await app.handle(new Request('http://localhost/openrouter/x', { method: 'DELETE', body: '' }))
    expect(res.status).toBe(405)
  })

  it('injects the server key and strips inbound Authorization', async () => {
    await drain(
      await build().handle(
        new Request('http://localhost/openrouter/chat/completions', {
          method: 'POST',
          headers: { Authorization: 'Bearer client-secret', 'content-type': 'application/json' },
          body: '{}',
        }),
      ),
    )
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${baseUrl}/chat/completions`)
    expect((init.headers as Headers).get('authorization')).toBe('Bearer k1')
  })

  /*
   * Апстрим просит `usage` сам, из серверного описания модели
   * (`supportsStreamUsage` в `inference/managed-models.ts`). У этой полосы
   * описания нет — она пересылает тело клиента как есть, — поэтому то же
   * правило применяется к телу. Без `stream_options.include_usage` сервер
   * стримит без `usage`, клиент не пишет размер контекста в ветку чата, и
   * указатель контекста молчит навсегда.
   */
  const sendTo = async (path: string, body: BodyInit, headers: Record<string, string>, streamUsage?: boolean) => {
    await drain(
      await build({ streamUsage }).handle(
        new Request(`http://localhost/openrouter${path}`, { method: 'POST', headers, body }),
      ),
    )
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    return init
  }

  const sentBody = async (body: unknown, streamUsage?: boolean) => {
    const init = await sendTo(
      '/chat/completions',
      JSON.stringify(body),
      { 'content-type': 'application/json' },
      streamUsage,
    )
    return JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer))
  }

  it('asks the upstream for usage on a streaming request', async () => {
    expect((await sentBody({ model: 'x', messages: [], stream: true })).stream_options).toEqual({
      include_usage: true,
    })
  })

  it('leaves a non-streaming request alone', async () => {
    expect((await sentBody({ model: 'x', messages: [] })).stream_options).toBeUndefined()
  })

  it('never overwrites stream options the client set itself', async () => {
    const body = { model: 'x', messages: [], stream: true, stream_options: { include_usage: false } }
    expect((await sentBody(body)).stream_options).toEqual({ include_usage: false })
  })

  it('stays out of the body when the deployment says the upstream has no usage', async () => {
    expect((await sentBody({ model: 'x', messages: [], stream: true }, false)).stream_options).toBeUndefined()
  })

  it('touches only chat completions', async () => {
    const init = await sendTo('/embeddings', JSON.stringify({ input: 'x', stream: true }), {
      'content-type': 'application/json',
    })
    expect(JSON.parse(new TextDecoder().decode(init.body as ArrayBuffer)).stream_options).toBeUndefined()
  })

  it('forwards a body that is not JSON byte for byte', async () => {
    const init = await sendTo('/chat/completions', 'not json', { 'content-type': 'text/plain' })
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe('not json')
  })

  it('forwards a malformed JSON body rather than failing the request', async () => {
    const init = await sendTo('/chat/completions', '{ broken', { 'content-type': 'application/json' })
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe('{ broken')
  })

  it('drops the inbound content-length when it rewrites the body', async () => {
    const body = JSON.stringify({ model: 'x', messages: [], stream: true })
    const init = await sendTo('/chat/completions', body, {
      'content-type': 'application/json',
      'content-length': String(body.length),
    })
    expect((init.headers as Headers).get('content-length')).toBeNull()
  })

  it('rotates to the next key when one returns 429', async () => {
    mockFetch.mockImplementation((_url: string, init: RequestInit) => {
      const auth = (init.headers as Headers).get('authorization')
      return Promise.resolve(auth === 'Bearer k1' ? status(429) : ok('from-k2'))
    })
    const res = await post(build({ apiKeys: ['k1', 'k2'], now: () => 1000 }))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('from-k2')
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  it('round-robins keys across successive successful requests', async () => {
    const seen: (string | null)[] = []
    mockFetch.mockImplementation((_url: string, init: RequestInit) => {
      seen.push((init.headers as Headers).get('authorization'))
      return Promise.resolve(ok())
    })
    const app = build({ apiKeys: ['k1', 'k2'], now: () => 1000 })
    await drain(await post(app))
    await drain(await post(app))
    expect(seen).toEqual(['Bearer k1', 'Bearer k2'])
  })

  it('returns 429 when every key is rate-limited', async () => {
    mockFetch.mockImplementation(() => Promise.resolve(status(429)))
    const res = await drain(await post(build({ apiKeys: ['k1', 'k2'], now: () => 1000 })))
    expect(res.status).toBe(429)
  })

  it('throttles per user beyond freeRpm', async () => {
    const app = build({ freeRpm: 1, now: () => 5000 })
    const first = await drain(await post(app))
    const second = await drain(await post(app))
    expect(first.status).toBe(200)
    expect(second.status).toBe(429)
    expect(second.headers.get('retry-after')).toBe('60')
  })
})

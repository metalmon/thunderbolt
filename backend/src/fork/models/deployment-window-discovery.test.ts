/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it, spyOn } from 'bun:test'

import { defaultModelsVersion, type SharedModel } from '@shared/defaults/models'

import { createDeploymentModelsPayload, createWindowDiscovery } from './deployment-window-discovery'

const rows = (...entries: Partial<SharedModel>[]): SharedModel[] =>
  entries.map((entry) => ({ url: null, contextWindow: null, ...entry }) as SharedModel)

describe('createWindowDiscovery', () => {
  it('reads a window from the endpoint the row names', async () => {
    const discover = createWindowDiscovery(async () => ({ data: [{ id: 'glm', context_length: 131072 }] }))

    const found = await discover(rows({ model: 'glm', url: 'https://gw.example/v1' }))

    expect(found.get('https://gw.example/v1|glm')).toBe(131072)
  })

  it('accepts the other spelling a gateway may proxy', async () => {
    // LM Studio's own REST shape says `max_context_length`; a perimeter gateway may
    // forward either, and refusing one of them would look like an unreachable endpoint
    const discover = createWindowDiscovery(async () => ({ data: [{ id: 'glm', max_context_length: 65536 }] }))

    expect((await discover(rows({ model: 'glm', url: 'https://gw/v1' }))).get('https://gw/v1|glm')).toBe(65536)
  })

  it('asks one endpoint once however many rows name it', async () => {
    const asked: string[] = []
    const discover = createWindowDiscovery(async (url) => {
      asked.push(url)
      return { data: [] }
    })

    await discover(
      rows(
        { model: 'a', url: 'https://gw/v1' },
        { model: 'b', url: 'https://gw/v1' },
        { model: 'c', url: 'https://gw/v1' },
      ),
    )

    // /config is unauthenticated: three rows must not become three outbound requests
    expect(asked).toHaveLength(1)
  })

  it('asks nothing for a row with no endpoint', async () => {
    const asked: string[] = []
    const discover = createWindowDiscovery(async (url) => {
      asked.push(url)
      return { data: [] }
    })

    const found = await discover(rows({ model: 'managed-one' }))

    expect(asked).toEqual([])
    expect(found.size).toBe(0)
  })

  it('asks nothing for a row that already states a window', async () => {
    const asked: string[] = []
    const discover = createWindowDiscovery(async (url) => {
      asked.push(url)
      return { data: [] }
    })

    await discover(rows({ model: 'pinned', url: 'https://gw/v1', contextWindow: 8192 }))

    expect(asked).toEqual([])
  })

  it.each([['not json at all'], [{ ok: true }], [{ data: 'nope' }], [null], [[]]])(
    'contributes nothing when the endpoint answers %p',
    async (body) => {
      const discover = createWindowDiscovery(async () => body)

      expect((await discover(rows({ model: 'glm', url: 'https://gw/v1' }))).size).toBe(0)
    },
  )

  it('contributes nothing and does not throw when the endpoint is unreachable', async () => {
    const discover = createWindowDiscovery(async () => {
      throw new Error('ECONNREFUSED')
    })

    expect((await discover(rows({ model: 'glm', url: 'https://gw/v1' }))).size).toBe(0)
  })

  it('probes an unreachable endpoint once per cache period, not once per request', async () => {
    // /config is unauthenticated: without caching the FAILURE too, one dead gateway turns
    // every incoming request into a fresh outbound probe and a fresh log line
    let probes = 0
    const discover = createWindowDiscovery(async () => {
      probes += 1
      throw new Error('ECONNREFUSED')
    })

    await discover(rows({ model: 'glm', url: 'https://gw/v1' }))
    await discover(rows({ model: 'glm', url: 'https://gw/v1' }))
    await discover(rows({ model: 'glm', url: 'https://gw/v1' }))

    expect(probes).toBe(1)
  })

  it('keeps the endpoints apart when one of several fails', async () => {
    const discover = createWindowDiscovery(async (url) => {
      if (url.includes('broken')) {
        throw new Error('ECONNREFUSED')
      }
      return { data: [{ id: 'glm', context_length: 4096 }] }
    })

    const found = await discover(
      rows({ model: 'glm', url: 'https://gw/v1' }, { model: 'glm', url: 'https://broken/v1' }),
    )

    expect(found.get('https://gw/v1|glm')).toBe(4096)
    expect(found.has('https://broken/v1|glm')).toBe(false)
  })

  it.each([[0], [-1], [1.5], ['131072'], [null]])('ignores a window reported as %p', async (value) => {
    // a zero or absent window switches auto-summarisation off in silence on the client
    const discover = createWindowDiscovery(async () => ({ data: [{ id: 'glm', context_length: value }] }))

    expect((await discover(rows({ model: 'glm', url: 'https://gw/v1' }))).size).toBe(0)
  })

  it('asks the endpoint for its model list, under the address it was given', async () => {
    const asked: string[] = []
    const discover = createWindowDiscovery(async (url) => {
      asked.push(url)
      return { data: [] }
    })

    await discover(rows({ model: 'glm', url: 'https://gw.example/v1' }))

    expect(asked).toEqual(['https://gw.example/v1/models'])
  })

  it('caches an endpoint, so repeated requests cost one probe', async () => {
    let calls = 0
    const discover = createWindowDiscovery(async () => {
      calls += 1
      return { data: [{ id: 'glm', context_length: 4096 }] }
    })

    await discover(rows({ model: 'glm', url: 'https://gw/v1' }))
    await discover(rows({ model: 'glm', url: 'https://gw/v1' }))

    expect(calls).toBe(1)
  })

  it('shares one in-flight probe between concurrent requests', async () => {
    let calls = 0
    const discover = createWindowDiscovery(async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { data: [{ id: 'glm', context_length: 4096 }] }
    })

    await Promise.all([
      discover(rows({ model: 'glm', url: 'https://gw/v1' })),
      discover(rows({ model: 'glm', url: 'https://gw/v1' })),
    ])

    expect(calls).toBe(1)
  })
})

describe('createDeploymentModelsPayload', () => {
  const raw = (...rows: Record<string, unknown>[]) => JSON.stringify(rows)
  const row = (extra: Record<string, unknown>) => ({ id: 'a', name: 'A', provider: 'custom', model: 'glm', ...extra })

  it('fills a null window from the endpoint', async () => {
    const payload = createDeploymentModelsPayload({
      raw: raw(row({ url: 'https://gw/v1' })),
      version: '',
      bundledVersion: 1,
      probe: async () => ({ data: [{ id: 'glm', context_length: 131072 }] }),
    })

    expect((await payload()).data[0]?.contextWindow).toBe(131072)
  })

  it('leaves a stated window alone, even when the endpoint reports a bigger one', async () => {
    // the operator pinned it deliberately; replacing it undoes a decision they paid
    // throughput for
    const payload = createDeploymentModelsPayload({
      raw: raw(row({ url: 'https://gw/v1', contextWindow: 8192 })),
      version: '',
      bundledVersion: 1,
      probe: async () => ({ data: [{ id: 'glm', context_length: 262144 }] }),
    })

    expect((await payload()).data[0]?.contextWindow).toBe(8192)
  })

  it('serves the catalog unchanged when the endpoint cannot be reached', async () => {
    const payload = createDeploymentModelsPayload({
      raw: raw(row({ url: 'https://gw/v1' })),
      version: '',
      bundledVersion: 1,
      probe: async () => {
        throw new Error('ECONNREFUSED')
      },
    })

    const served = await payload()
    expect(served.data[0]?.contextWindow).toBeNull()
    expect(served.data).toHaveLength(1)
  })

  it('parses the catalog once, and reads the windows every time', async () => {
    let probes = 0
    const payload = createDeploymentModelsPayload({
      raw: raw(row({ url: 'https://gw/v1' })),
      version: '',
      bundledVersion: 1,
      probe: async () => {
        probes += 1
        return { data: [{ id: 'glm', context_length: 4096 }] }
      },
    })

    await payload()
    await payload()

    // one probe, because of the five-minute cache — not because the payload is frozen
    expect(probes).toBe(1)
  })

  it('names the first row of the published set as the default model', async () => {
    const payload = createDeploymentModelsPayload({
      raw: raw(row({ id: 'first', url: null }), row({ id: 'second', url: null })),
      version: '',
      bundledVersion: 1,
      probe: async () => ({ data: [] }),
    })

    expect((await payload()).defaultModelId).toBe('first')
  })

  it('names a row with no window once, not once per request', async () => {
    // the same amplifier in the log: a row that stays windowless is worth one line, not
    // one line per caller of an unauthenticated route
    const lines: string[] = []
    const warn = spyOn(console, 'warn').mockImplementation((line: string) => void lines.push(line))
    try {
      const payload = createDeploymentModelsPayload({
        raw: raw(row({ url: 'https://gw/v1' })),
        version: '',
        bundledVersion: 1,
        probe: async () => ({ data: [] }),
      })

      await payload()
      await payload()
      await payload()

      expect(lines.filter((line) => line.includes('No context window')).length).toBe(1)
    } finally {
      warn.mockRestore()
    }
  })

  it('falls back to the bundled catalog when the environment publishes nothing', async () => {
    const payload = createDeploymentModelsPayload({ raw: '', version: '', bundledVersion: 1 })

    expect((await payload()).version).toBe(defaultModelsVersion)
  })
})

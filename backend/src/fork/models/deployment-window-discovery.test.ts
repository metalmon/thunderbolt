/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it, spyOn } from 'bun:test'

import { defaultModelsVersion, type SharedModel } from '@shared/defaults/models'

import { createDeploymentModelsPayload, createLaneFacts, createWindowDiscovery } from './deployment-window-discovery'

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

describe('createLaneFacts', () => {
  const lane = 'http://gw.example/v1'

  const props = (nCtx: number, levels: string[] = [], supports = levels.length > 0) => ({
    default_generation_settings: { n_ctx: nCtx },
    chat_template_caps: { reasoning_effort_levels: levels, supports_reasoning_effort: supports },
  })

  /** Answers `/models` from `served`, and `/props?model=` from `byModel`. */
  const server = (served: string[], byModel: Record<string, unknown>) => {
    const asked: string[] = []
    const probe = async (url: string) => {
      asked.push(url)
      if (url.endsWith('/models')) return { data: served.map((id) => ({ id })) }
      const id = new URL(url).searchParams.get('model') ?? ''
      if (!(id in byModel)) throw new Error(`no props for ${id}`)
      return byModel[id]
    }
    return { asked, probe }
  }

  const laneRows = (...ids: [string, string][]) =>
    rows(...ids.map(([id, model]) => ({ id, model, provider: 'managed' }) as Partial<SharedModel>))

  it('reads the window and the effort levels per model', async () => {
    const { probe } = server(['qwen4-35b-a3b'], { 'qwen4-35b-a3b': props(262144, ['low', 'high', 'xhigh']) })

    const facts = await createLaneFacts(probe)(lane, laneRows(['row-1', 'qwen4-35b-a3b']))

    expect(facts['row-1']).toEqual({
      model: 'qwen4-35b-a3b',
      present: true,
      contextWindow: 262144,
      reasoningEfforts: ['low', 'high', 'xhigh'],
    })
  })

  it('reports no efforts when the server says it honours none', async () => {
    const { probe } = server(['small'], { small: props(65536, [], false) })

    expect((await createLaneFacts(probe)(lane, laneRows(['row-1', 'small'])))['row-1'].reasoningEfforts).toEqual([])
  })

  it('never takes the router root answer for a window', async () => {
    // A router-mode llama-server answers the bare /props with n_ctx 0 and no model.
    const { probe } = server(['m'], { m: props(0, ['low']) })

    expect((await createLaneFacts(probe)(lane, laneRows(['row-1', 'm'])))['row-1'].contextWindow).toBeNull()
  })

  it('asks for properties with the model named, not the bare path', async () => {
    const { asked, probe } = server(['m'], { m: props(1024) })

    await createLaneFacts(probe)(lane, laneRows(['row-1', 'm']))

    expect(asked.some((url) => url.includes('/props?model=m') && url.includes('autoload=false'))).toBe(true)
    expect(asked.some((url) => url.includes('/v1/props'))).toBe(false)
  })

  it('reports a declared model the server does not serve', async () => {
    const { probe } = server([], {})

    expect((await createLaneFacts(probe)(lane, laneRows(['row-1', 'gone'])))['row-1']).toEqual({
      model: 'gone',
      present: false,
      contextWindow: null,
      reasoningEfforts: [],
    })
  })

  it('keeps the last measured window when the model goes missing', async () => {
    let served = ['m']
    const probe = async (url: string) => {
      if (url.endsWith('/models')) return { data: served.map((id) => ({ id })) }
      return props(4096, ['high'])
    }
    let clock = 0
    const facts = createLaneFacts(probe, () => clock)

    expect((await facts(lane, laneRows(['row-1', 'm'])))['row-1'].contextWindow).toBe(4096)
    served = []
    clock += 300_001
    const after = (await facts(lane, laneRows(['row-1', 'm'])))['row-1']

    expect(after.present).toBe(false)
    expect(after.contextWindow).toBe(4096)
  })

  it('keeps the models whose properties answered when one of them fails', async () => {
    // `autoload=false` means an unloaded model can refuse while its neighbours answer;
    // one refusal must not void the whole set.
    const probe = async (url: string) => {
      if (url.endsWith('/models')) return { data: [{ id: 'good' }, { id: 'bad' }] }
      if (url.includes('model=bad')) throw new Error('not loaded')
      return props(4096, ['high'])
    }

    const facts = await createLaneFacts(probe)(lane, laneRows(['row-good', 'good'], ['row-bad', 'bad']))

    expect(facts['row-good']).toMatchObject({ present: true, contextWindow: 4096 })
    expect(facts['row-bad']).toMatchObject({ present: true, contextWindow: null, reasoningEfforts: [] })
  })

  it('asks for every model at once, not one after another', async () => {
    let open = 0
    let peak = 0
    const probe = async (url: string) => {
      if (url.endsWith('/models')) return { data: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }
      open += 1
      peak = Math.max(peak, open)
      await new Promise((resolve) => setTimeout(resolve, 5))
      open -= 1
      return props(1024)
    }

    await createLaneFacts(probe)(lane, laneRows(['r-a', 'a'], ['r-b', 'b'], ['r-c', 'c']))

    expect(peak).toBeGreaterThan(1)
  })

  it('publishes nothing and throws nothing when the endpoint is unreachable', async () => {
    const facts = await createLaneFacts(async () => {
      throw new Error('down')
    })(lane, laneRows(['row-1', 'm']))

    expect(facts).toEqual({})
  })

  it('asks the endpoint at most once per cache period', async () => {
    const { asked, probe } = server(['m'], { m: props(1024) })
    const facts = createLaneFacts(probe)

    await facts(lane, laneRows(['row-1', 'm']))
    const first = asked.length
    await facts(lane, laneRows(['row-1', 'm']))

    expect(asked.length).toBe(first)
  })

  it('only looks at rows the lane serves', async () => {
    const { asked, probe } = server(['m'], { m: props(1024) })

    const facts = await createLaneFacts(probe)(
      lane,
      rows({ id: 'other', model: 'm', provider: 'openai', url: 'https://api.openai.com/v1' } as Partial<SharedModel>),
    )

    expect(facts).toEqual({})
    expect(asked).toEqual([])
  })
})

describe('createDeploymentModelsPayload — facts', () => {
  const raw = JSON.stringify([{ id: 'row-1', name: 'Qwen', provider: 'managed', model: 'qwen4-35b-a3b' }])

  const probe = async (url: string) => {
    if (url.endsWith('/models')) return { data: [{ id: 'qwen4-35b-a3b' }] }
    return {
      default_generation_settings: { n_ctx: 262144 },
      chat_template_caps: { reasoning_effort_levels: ['low', 'high'], supports_reasoning_effort: true },
    }
  }

  it('publishes the lane facts beside the set', async () => {
    const payload = await createDeploymentModelsPayload({
      raw,
      version: '',
      probe,
      laneBaseUrl: 'http://gw.example/v1',
    })()

    expect(payload.modelFacts['row-1']).toMatchObject({ present: true, contextWindow: 262144 })
  })

  it('reaches for no address of its own when the caller named none', async () => {
    // The lane's address is deployment configuration and arrives from settings. Reading
    // it here as well would mean a fixture with a `managed` row firing a real request at
    // whatever the developer's .env happens to hold — and the legacy OpenRouter fallback
    // would have aimed the props probe at openrouter.ai.
    let asked = 0
    const counting = async () => {
      asked += 1
      return { data: [] }
    }

    const payload = await createDeploymentModelsPayload({ raw, version: '', probe: counting })()

    expect(payload.modelFacts).toEqual({})
    expect(asked).toBe(0)
  })

  it('publishes an empty set of facts when no catalog was declared', async () => {
    const payload = await createDeploymentModelsPayload({ raw: '', version: '', probe })()

    expect(payload.modelFacts).toEqual({})
  })
})

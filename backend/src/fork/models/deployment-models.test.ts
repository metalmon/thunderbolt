/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it, spyOn } from 'bun:test'

import type { SharedModel } from '@shared/defaults/models'

import { parseDeploymentModels, reportUnknownWindows } from './deployment-models'

const row = {
  id: 'c88aff83-95d1-4d3c-9a05-c78b93c67306',
  name: 'Qwen3.6 35B',
  provider: 'openrouter',
  model: 'Qwen3.6-35B-A3B-AWQ',
  isSystem: 1,
  enabled: 1,
  isConfidential: 0,
  contextWindow: 32768,
  toolUsage: 1,
  startWithReasoning: 0,
  supportsParallelToolCalls: 0,
  deletedAt: null,
  url: null,
  defaultHash: null,
  vendor: 'qwen',
  description: 'Stand model',
  userId: null,
}

const quiet = <T>(run: () => T): T => {
  const error = spyOn(console, 'error').mockImplementation(() => undefined)
  const info = spyOn(console, 'info').mockImplementation(() => undefined)
  try {
    return run()
  } finally {
    error.mockRestore()
    info.mockRestore()
  }
}

describe('parseDeploymentModels', () => {
  it('publishes nothing when unconfigured', () => {
    expect(parseDeploymentModels({ raw: '', version: '', bundledVersion: 11 })).toBeNull()
  })

  it('publishes a row at the declared version', () => {
    const published = parseDeploymentModels({ raw: JSON.stringify([row]), version: '12', bundledVersion: 11 })
    expect(published?.version).toBe(12)
    expect(published?.data).toHaveLength(1)
    expect(published?.data[0]?.model).toBe('Qwen3.6-35B-A3B-AWQ')
  })

  it('derives the version when none is given: bundled + 1', () => {
    expect(parseDeploymentModels({ raw: JSON.stringify([row]), version: '', bundledVersion: 11 })?.version).toBe(12)
    expect(parseDeploymentModels({ raw: JSON.stringify([row]), version: '   ', bundledVersion: 20 })?.version).toBe(21)
  })

  it('drops a malformed entry and keeps the rest', () => {
    const published = quiet(() =>
      parseDeploymentModels({
        raw: JSON.stringify([row, { id: 'broken' }, { ...row, id: 'second', model: 'other' }]),
        version: '12',
        bundledVersion: 11,
      }),
    )
    expect(published?.data.map((m) => m.id)).toEqual([row.id, 'second'])
  })

  it('treats an unknown provider as a malformed entry', () => {
    const published = quiet(() =>
      parseDeploymentModels({
        raw: JSON.stringify([{ ...row, provider: 'homegrown' }]),
        version: '12',
        bundledVersion: 11,
      }),
    )
    expect(published).toBeNull()
  })

  it('rejects a version that does not exceed the bundle — a client would ignore it in silence', () => {
    for (const version of ['11', '10']) {
      expect(quiet(() => parseDeploymentModels({ raw: JSON.stringify([row]), version, bundledVersion: 11 }))).toBeNull()
    }
  })

  it('rejects a version that is not a number', () => {
    expect(
      quiet(() => parseDeploymentModels({ raw: JSON.stringify([row]), version: 'latest', bundledVersion: 11 })),
    ).toBeNull()
  })

  it('survives input that is not JSON', () => {
    expect(quiet(() => parseDeploymentModels({ raw: '{not json', version: '12', bundledVersion: 11 }))).toBeNull()
  })

  it('rejects input that is not an array', () => {
    expect(
      quiet(() => parseDeploymentModels({ raw: JSON.stringify(row), version: '12', bundledVersion: 11 })),
    ).toBeNull()
  })

  it('rejects an empty array — that is a typo, not "publish zero models"', () => {
    expect(quiet(() => parseDeploymentModels({ raw: '[]', version: '12', bundledVersion: 11 }))).toBeNull()
  })

  it('fills optional fields so an entry can be written short', () => {
    const short = { id: 'short', name: 'Short row', provider: 'custom', model: 'm', url: 'https://example.test/v1' }
    const published = parseDeploymentModels({ raw: JSON.stringify([short]), version: '12', bundledVersion: 11 })
    const parsed = published?.data[0]
    expect(parsed?.enabled).toBe(1)
    expect(parsed?.isSystem).toBe(1)
    expect(parsed?.toolUsage).toBe(1)
    expect(parsed?.deletedAt).toBeNull()
    expect(parsed?.userId).toBeNull()
  })
})

describe('a row may declare that its model reads images', () => {
  /*
   * It has to be declarable at all. The client resolves image support from the bundled
   * map — keyed by the BUNDLED rows' ids — or from a probe only the composer runs, so a
   * deployment row answered `undefined` forever and a page handed to the agent degraded
   * to a note about a page, which reads as "the app cannot show pages".
   */
  it('collects the declaration into the map, keyed by the row id', () => {
    const published = quiet(() =>
      parseDeploymentModels({
        raw: JSON.stringify([{ ...row, id: 'sherpa-qwen36-35b', imageSupport: 'supported' }]),
        version: '',
        bundledVersion: 11,
      }),
    )

    expect(published?.imageSupport).toEqual({ 'sherpa-qwen36-35b': 'supported' })
  })

  /* `SharedModel` has no such field, and the row must keep matching it. */
  it('keeps the declaration out of the row itself', () => {
    const published = quiet(() =>
      parseDeploymentModels({
        raw: JSON.stringify([{ ...row, imageSupport: 'supported' }]),
        version: '',
        bundledVersion: 11,
      }),
    )

    expect(published?.data[0]).not.toHaveProperty('imageSupport')
  })

  it('says nothing when no row declares anything', () => {
    const published = quiet(() =>
      parseDeploymentModels({ raw: JSON.stringify([row]), version: '', bundledVersion: 11 }),
    )

    expect(published?.imageSupport).toEqual({})
  })

  /* A typo must not pass as a declaration: the row is dropped, loudly, like any other
   * invalid row — never accepted with the field ignored. */
  it('drops a row whose declaration is not one of the two words', () => {
    const published = quiet(() =>
      parseDeploymentModels({
        raw: JSON.stringify([{ ...row, imageSupport: 'yes' }]),
        version: '',
        bundledVersion: 11,
      }),
    )

    expect(published).toBeNull()
  })
})

describe('a catalog row may name a local engine', () => {
  it.each([['llamacpp'], ['lmstudio']] as const)('accepts a %s row, because a perimeter may serve one', (provider) => {
    // the client's models table and SharedModel already accept these, so a row of either
    // kind reaches a device and works; the backend was the only place still refusing one
    const set = parseDeploymentModels({
      raw: JSON.stringify([{ id: 'x', name: 'X', provider, model: 'probe', url: 'http://gw:1234/v1' }]),
      version: '',
      bundledVersion: 1,
    })

    // compared as a value: the point is that the row survived parsing with that provider,
    // and `SharedModel['provider']` is narrower on this branch than on the assembled tree
    expect(String(set?.data[0]?.provider)).toBe(provider)
  })
})

describe('reportUnknownWindows', () => {
  const row = (entry: Partial<SharedModel>): SharedModel =>
    ({ url: null, contextWindow: null, ...entry }) as SharedModel

  it('names a row whose window is still unknown after discovery', () => {
    const logged: string[] = []

    reportUnknownWindows([row({ id: 'a', model: 'glm', url: 'https://gw/v1' })], (line) => logged.push(line))

    const said = logged.join(String.fromCharCode(10))
    expect(said).toContain('glm')
    expect(said).toContain('https://gw/v1')
  })

  it('says nothing about a row that has a window, or none to ask', () => {
    // a hosted or managed row has no endpoint; that is not a misconfiguration
    const logged: string[] = []

    reportUnknownWindows(
      [
        row({ id: 'a', model: 'glm', url: 'https://gw/v1', contextWindow: 4096 }),
        row({ id: 'b', model: 'managed-one' }),
      ],
      (line) => logged.push(line),
    )

    expect(logged).toEqual([])
  })

  it('names every such row, not just the first', () => {
    const logged: string[] = []

    reportUnknownWindows(
      [row({ id: 'a', model: 'one', url: 'https://gw/v1' }), row({ id: 'b', model: 'two', url: 'https://gw2/v1' })],
      (line) => logged.push(line),
    )

    expect(logged).toHaveLength(2)
  })
})

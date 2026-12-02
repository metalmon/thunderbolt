/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import ollamaShapedModels from './fixtures/llamacpp-models-ollama-shape.json'
import upstreamModels from './fixtures/llamacpp-models-upstream.json'
import lmBackendProps from './fixtures/llamacpp-props-lmstudio-backend.json'
import upstreamProps from './fixtures/llamacpp-props-upstream.json'
import type { JsonGet } from './discovery'
import { discoverLlamaCpp } from './llamacpp-adapter'

const base = 'http://localhost:8080/v1'
const gguf = 'C:\\models\\lmstudio-community\\Qwen3.5-4B-GGUF\\Qwen3.5-4B-Q4_K_M.gguf'

/** Serves whatever each endpoint of a measured build returned. */
const serving =
  (props: unknown, models: unknown): JsonGet =>
  async (url) =>
    url.includes('/props') ? props : models

const upstream = serving(upstreamProps, upstreamModels)
const lmBackend = serving(lmBackendProps, ollamaShapedModels)

/** The same build with its reported modalities changed. */
const withModalities = (modalities: Record<string, unknown> | undefined) =>
  serving({ ...upstreamProps, modalities }, upstreamModels)

/** The same build with one `chat_template_caps` field changed. */
const withCaps = (caps: Record<string, unknown> | undefined) =>
  serving({ ...upstreamProps, chat_template_caps: caps }, upstreamModels)

describe('discoverLlamaCpp', () => {
  it('asks for properties without loading a model', async () => {
    const asked: string[] = []
    await discoverLlamaCpp(base, async (url) => {
      asked.push(url)
      return url.includes('/props') ? upstreamProps : upstreamModels
    })

    // a bare /props on a router-mode server loads a model just to answer
    expect(asked).toContain('http://localhost:8080/props?autoload=false')
    expect(asked).toContain('http://localhost:8080/v1/models')
  })

  it('reads the window from default_generation_settings', async () => {
    const discovery = await discoverLlamaCpp(base, upstream)

    expect(discovery.contextWindow('probe-upstream')).toBe(262144)
  })

  it('reads the id from data[] when the build offers it', async () => {
    const { models } = await discoverLlamaCpp(base, upstream)

    expect(models.map(({ id }) => id)).toEqual(['probe-upstream'])
  })

  it('falls back to models[].model where there is no data[]', async () => {
    // LM Studio's bundled backend answers /v1/models in Ollama's shape only; an
    // OpenAI-shaped parser finds nothing at all against it
    const { models } = await discoverLlamaCpp(base, lmBackend)

    expect(models.map(({ id }) => id)).toEqual([gguf])
  })

  it('sends a Windows-path id onward untouched', async () => {
    const { models } = await discoverLlamaCpp(base, lmBackend)

    // without --alias the id IS the path, backslashes and drive letter included
    expect(models[0].id).toBe(gguf)
    expect(models[0].id).toContain('\\')
  })

  it('serves one model, so everything reported applies to it', async () => {
    const discovery = await discoverLlamaCpp(base, lmBackend)

    expect(discovery.contextWindow(gguf)).toBe(262144)
    expect(discovery.reasoning(gguf)).toEqual({ kind: 'absent' })
  })

  it('reads supports_reasoning_effort false as absent', async () => {
    const discovery = await discoverLlamaCpp(base, upstream)

    expect(discovery.reasoning('probe-upstream')).toEqual({ kind: 'absent' })
  })

  it('reads an empty levels array beside a false boolean as absent', async () => {
    const discovery = await discoverLlamaCpp(
      base,
      withCaps({ supports_reasoning_effort: false, reasoning_effort_levels: [] }),
    )

    expect(discovery.reasoning('probe-upstream')).toEqual({ kind: 'absent' })
  })

  it('reads a non-empty levels array as those levels', async () => {
    const discovery = await discoverLlamaCpp(
      base,
      withCaps({ supports_reasoning_effort: true, reasoning_effort_levels: ['low', 'medium', 'high'] }),
    )

    expect(discovery.reasoning('probe-upstream')).toEqual({ kind: 'levels', levels: ['low', 'medium', 'high'] })
  })

  it('prefers the levels array over a true boolean that names nothing', async () => {
    const discovery = await discoverLlamaCpp(base, withCaps({ supports_reasoning_effort: true }))

    // the template honours effort but the build did not enumerate the levels
    expect(discovery.reasoning('probe-upstream')).toEqual({ kind: 'unknown' })
  })

  it('reads a build carrying neither field as unknown, never as absent', async () => {
    const discovery = await discoverLlamaCpp(base, withCaps({ supports_tools: true }))

    expect(discovery.reasoning('probe-upstream')).toEqual({ kind: 'unknown' })
  })

  it('reads a build with no chat_template_caps at all as unknown', async () => {
    const discovery = await discoverLlamaCpp(base, withCaps(undefined))

    expect(discovery.reasoning('probe-upstream')).toEqual({ kind: 'unknown' })
  })

  it('reports tool support from the template capabilities', async () => {
    const discovery = await discoverLlamaCpp(base, upstream)

    expect(discovery.tools('probe-upstream')).toBe(true)
    expect((await discoverLlamaCpp(base, withCaps({}))).tools('probe-upstream')).toBe('unknown')
  })

  it('calls every served model a chat model', async () => {
    const { models } = await discoverLlamaCpp(base, upstream)

    expect(models.map(({ kind }) => kind)).toEqual(['chat'])
  })

  it('reports an unreachable endpoint rather than calling it a server with no models', async () => {
    expect(
      discoverLlamaCpp(base, async () => {
        throw new Error('ECONNREFUSED')
      }),
    ).rejects.toThrow('ECONNREFUSED')
  })

  it('still lists models when /props fails but the list answers', async () => {
    // a window it cannot read must read as unknown, not as zero
    const discovery = await discoverLlamaCpp(base, async (url) => {
      if (url.includes('/props')) {
        throw new Error('ECONNREFUSED')
      }
      return upstreamModels
    })

    expect(discovery.models.map(({ id }) => id)).toEqual(['probe-upstream'])
    expect(discovery.contextWindow('probe-upstream')).toBe('unknown')
    expect(discovery.reasoning('probe-upstream')).toEqual({ kind: 'unknown' })
  })

  it('yields no models when the list is an OpenAI-shaped body from something else', async () => {
    const discovery = await discoverLlamaCpp(base, serving(upstreamProps, { object: 'list', data: [{}] }))

    expect(discovery.models).toEqual([])
  })

  it('yields no models when the body is an error with status 200', async () => {
    const discovery = await discoverLlamaCpp(base, serving({ error: 'nope' }, { error: 'nope' }))

    expect(discovery.models).toEqual([])
  })
})

describe('router mode: many models behind one address', () => {
  /*
   * A router-mode server serves many models at one address and `/props` describes only the
   * one the request routes to — by the `model` query parameter. Asking once and spreading
   * that answer over the whole list put a sighted model's verdict on a blind one.
   */
  const twoModels = { object: 'list', data: [{ id: 'sighted' }, { id: 'blind' }] }

  /** Each id gets the properties of the model with that id, by the routed query. */
  const routed =
    (perId: Record<string, unknown>): JsonGet =>
    async (url) => {
      if (!url.includes('/props')) {
        return twoModels
      }
      const asked = new URL(url).searchParams.get('model') ?? ''
      const props = perId[asked]
      if (props === undefined) {
        throw new Error('model not loaded')
      }
      return props
    }

  it('asks for each listed model by name, without loading it', async () => {
    const asked: string[] = []
    const probe = routed({
      sighted: { ...upstreamProps, modalities: { vision: true } },
      blind: { ...upstreamProps, modalities: { vision: false } },
    })

    const discovery = await discoverLlamaCpp(base, async (url) => {
      asked.push(url)
      return probe(url)
    })

    expect(asked).toContain('http://localhost:8080/props?model=sighted&autoload=false')
    expect(asked).toContain('http://localhost:8080/props?model=blind&autoload=false')
    expect(discovery.images('sighted')).toBe('supported')
    expect(discovery.images('blind')).toBe('unsupported')
  })

  it("keeps each model's own window and reasoning, not the first answer for all", async () => {
    const discovery = await discoverLlamaCpp(
      base,
      routed({
        sighted: { ...upstreamProps, default_generation_settings: { n_ctx: 8192 } },
        blind: { ...upstreamProps, default_generation_settings: { n_ctx: 262144 } },
      }),
    )

    expect(discovery.contextWindow('sighted')).toBe(8192)
    expect(discovery.contextWindow('blind')).toBe(262144)
  })

  it('leaves a model nobody has loaded unknown, and still answers for its neighbour', async () => {
    // `autoload=false` declines to load a model just to be asked, so silence is normal here.
    const discovery = await discoverLlamaCpp(
      base,
      routed({ sighted: { ...upstreamProps, modalities: { vision: true } } }),
    )

    expect(discovery.models.map(({ id }) => id)).toEqual(['sighted', 'blind'])
    expect(discovery.images('sighted')).toBe('supported')
    expect(discovery.images('blind')).toBe('unknown')
    expect(discovery.contextWindow('blind')).toBe('unknown')
  })
})

describe('image support, as /props reports it', () => {
  /*
   * Read, not probed and not declared: `/props` answers `modalities.vision` as a boolean,
   * and one `llama-server` serves one model, so it applies to every id the list returns —
   * the same reasoning the window already follows.
   */
  it('reads vision from modalities, both ways', async () => {
    const sees = await discoverLlamaCpp(base, withModalities({ vision: true, video: false, audio: false }))
    const blind = await discoverLlamaCpp(base, withModalities({ vision: false, video: false, audio: false }))
    const [id] = sees.models.map((model) => model.id)

    expect(sees.images(id)).toBe('supported')
    expect(blind.images(id)).toBe('unsupported')
  })

  it('stays unknown when the build reports no modalities, rather than guessing', async () => {
    const quiet = await discoverLlamaCpp(base, withModalities(undefined))
    const [id] = quiet.models.map((model) => model.id)

    expect(quiet.images(id)).toBe('unknown')
    expect(quiet.images('never-served')).toBe('unknown')
  })
})

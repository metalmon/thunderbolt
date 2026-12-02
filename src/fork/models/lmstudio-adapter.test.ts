/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import measured from './fixtures/lmstudio-v1.json'
import { discoverLmStudio } from './lmstudio-adapter'
import type { JsonGet } from './discovery'

const base = 'http://localhost:1234/v1'

const serving =
  (body: unknown): JsonGet =>
  async () =>
    body

const measuredGet = serving(measured)
const rejecting: JsonGet = async () => {
  throw new Error('ECONNREFUSED')
}

describe('discoverLmStudio', () => {
  it('asks the v1 REST endpoint, not the OpenAI-compatible one', async () => {
    const asked: string[] = []
    await discoverLmStudio(base, async (url) => {
      asked.push(url)
      return measured
    })

    // the OpenAI-compatible base ends in /v1; the REST API lives beside it
    expect(asked).toEqual(['http://localhost:1234/api/v1/models'])
  })

  it('keeps a path prefix a reverse proxy added', async () => {
    const asked: string[] = []
    await discoverLmStudio('https://box.example/lms/v1', async (url) => {
      asked.push(url)
      return measured
    })

    expect(asked).toEqual(['https://box.example/lms/api/v1/models'])
  })

  /*
   * The whole point of reading it rather than probing or asking an operator to declare
   * it: LM Studio answers outright, per model, and a boolean is a definite answer. A
   * local vision model used to resolve to "not declared", so the agent was handed a note
   * about a page instead of the page.
   */
  it('reads image support from capabilities.vision, both ways', async () => {
    const discovery = await discoverLmStudio(
      base,
      serving({
        models: [
          { key: 'sees', type: 'llm', capabilities: { vision: true } },
          { key: 'blind', type: 'llm', capabilities: { vision: false } },
        ],
      }),
    )

    expect(discovery.images('sees')).toBe('supported')
    expect(discovery.images('blind')).toBe('unsupported')
  })

  it('leaves image support unknown when the server does not say', async () => {
    const discovery = await discoverLmStudio(base, serving({ models: [{ key: 'quiet', type: 'llm' }] }))

    expect(discovery.images('quiet')).toBe('unknown')
    expect(discovery.images('never-listed')).toBe('unknown')
  })

  it('collapses entries identical in every field', async () => {
    // measured: a list may splice in models served over LM-Link from a neighbouring
    // machine, with no field marking which is which — the duplicate pair is byte-identical
    const { models } = await discoverLmStudio(base, measuredGet)

    expect(models.filter(({ id }) => id === 'qwen/qwen3.5-9b')).toHaveLength(1)
  })

  it('prefers the loaded context length over the model maximum', async () => {
    const discovery = await discoverLmStudio(base, measuredGet)

    expect(discovery.contextWindow('zai-org/glm-4.7-flash')).toBe(131072)
  })

  it('falls back to the model maximum when nothing is loaded', async () => {
    const discovery = await discoverLmStudio(base, measuredGet)

    expect(discovery.contextWindow('qwen/qwen3.5-9b')).toBe(262144)
  })

  it('reads the reported options and default', async () => {
    const discovery = await discoverLmStudio(base, measuredGet)

    expect(discovery.reasoning('qwen/qwen3.5-9b')).toEqual({
      kind: 'levels',
      levels: ['off', 'on'],
      default: 'on',
    })
  })

  it('reads a missing reasoning block as unknown, never as absent', async () => {
    // measured on two installations: the same unsloth artifact carries the field on one
    // and not the other, and a model reached over LM-Link always arrives without it.
    // So absence marks the delivery path, not the model.
    const discovery = await discoverLmStudio(base, measuredGet)

    expect(discovery.reasoning('unsloth/qwen3.5-4b')).toEqual({ kind: 'unknown' })
  })

  it('maps the v1 type taxonomy and files an unfamiliar type as other', async () => {
    // v0 and v1 disagree (`embeddings` vs `embedding`, one model `vlm` vs `llm`), so the
    // adapter is pinned to v1 and must not guess at a type it has not seen
    const { models } = await discoverLmStudio(base, measuredGet)
    const kindOf = (id: string) => models.find((model) => model.id === id)?.kind

    expect(kindOf('qwen/qwen3.5-9b')).toBe('chat')
    expect(kindOf('text-embedding-nomic-embed-text-v1.5')).toBe('embedding')
    expect(kindOf('KimChen/some-decider')).toBe('router')
    expect(kindOf('ggml-org/future-thing')).toBe('other')
  })

  it('reports tool use where the server states it, and unknown where it does not', async () => {
    const discovery = await discoverLmStudio(base, measuredGet)

    expect(discovery.tools('qwen/qwen3.5-9b')).toBe(true)
    expect(discovery.tools('unsloth/qwen3.5-4b')).toBe(false)
    expect(discovery.tools('text-embedding-nomic-embed-text-v1.5')).toBe('unknown')
  })

  it('answers unknown for a model it never saw', async () => {
    const discovery = await discoverLmStudio(base, measuredGet)

    expect(discovery.contextWindow('nothing/here')).toBe('unknown')
    expect(discovery.reasoning('nothing/here')).toEqual({ kind: 'unknown' })
  })

  it('reports an unreachable endpoint rather than calling it a server with no models', async () => {
    // the two look identical to a user, and only one of them is their address to fix
    expect(discoverLmStudio(base, rejecting)).rejects.toThrow('ECONNREFUSED')
  })

  it('yields no models when the body is an error with status 200', async () => {
    // measured: /api/v2/models and /api answer HTTP 200 with
    // {"error":"Unexpected endpoint or method…"}. Status codes cannot be trusted here.
    const discovery = await discoverLmStudio(base, serving({ error: 'Unexpected endpoint or method.' }))

    expect(discovery.models).toEqual([])
  })

  it('yields no models when the body is not the shape it expects', async () => {
    for (const body of [null, 'a string', 42, [], { data: [{ id: 'openai-shaped' }] }]) {
      expect((await discoverLmStudio(base, serving(body))).models).toEqual([])
    }
  })

  it('skips an entry with no key rather than inventing one', async () => {
    const discovery = await discoverLmStudio(
      base,
      serving({
        models: [
          { type: 'llm', max_context_length: 4096 },
          { key: 'good/one', type: 'llm' },
        ],
      }),
    )

    expect(discovery.models.map(({ id }) => id)).toEqual(['good/one'])
  })
})

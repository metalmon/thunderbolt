/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'

import type { Model } from '@/types'
import { applyModelFacts, modelReasoningEfforts, type ModelFacts } from './model-facts'

const row = (over: Partial<Model> = {}): Model =>
  ({ id: 'row-1', model: 'qwen4-35b-a3b', provider: 'managed', contextWindow: 262144, ...over }) as Model

const facts = (over: Partial<ModelFacts[string]> = {}): ModelFacts => ({
  'row-1': { model: 'qwen4-35b-a3b', present: true, contextWindow: 65536, reasoningEfforts: ['low', 'high'], ...over },
})

describe('applyModelFacts', () => {
  it('lets a measured window win over the declared one', () => {
    expect(applyModelFacts([row()], facts())[0].contextWindow).toBe(65536)
  })

  it('keeps the declared window when the backend published no facts', () => {
    // A client newer than its backend: the field is simply absent, and nothing changes.
    expect(applyModelFacts([row()], undefined)[0].contextWindow).toBe(262144)
  })

  it('keeps the last measured window for a model the server stopped serving', () => {
    const withLast = facts({ present: false, contextWindow: 65536 })

    expect(applyModelFacts([row()], withLast)[0].contextWindow).toBe(65536)
  })

  it('leaves the declared window alone when the fact carries no measurement', () => {
    expect(applyModelFacts([row()], facts({ contextWindow: null }))[0].contextWindow).toBe(262144)
  })

  it('returns the very same array when nothing matched', () => {
    // Referential equality, so a render that depends on the list does not churn.
    const models = [row({ id: 'other' })]

    expect(applyModelFacts(models, facts())).toBe(models)
  })

  it('returns the very same array when there are no facts at all', () => {
    const models = [row()]

    expect(applyModelFacts(models, undefined)).toBe(models)
  })
})

describe('modelReasoningEfforts', () => {
  it('reports the levels the server named', () => {
    expect(modelReasoningEfforts(row(), facts())).toEqual(['low', 'high'])
  })

  it('reports an empty list when the server said it honours none', () => {
    // Empty is an answer — "no control" — and must not read as "unknown".
    expect(modelReasoningEfforts(row(), facts({ reasoningEfforts: [] }))).toEqual([])
  })

  it('reports nothing when there is no fact for the row', () => {
    expect(modelReasoningEfforts(row({ id: 'other' }), facts())).toBeUndefined()
    expect(modelReasoningEfforts(row(), undefined)).toBeUndefined()
  })
})

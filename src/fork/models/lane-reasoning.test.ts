/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'

import { noReasoningEffort } from '@shared/reasoning-effort'
import type { Model } from '@/types'
import { laneReasoningCapabilities } from './lane-reasoning'

const row = (provider = 'managed'): Model => ({ id: 'row-1', model: 'q', provider }) as Model

describe('laneReasoningCapabilities', () => {
  it('turns the levels the server named into a ladder', () => {
    const caps = laneReasoningCapabilities(row(), {
      'row-1': { model: 'q', present: true, contextWindow: null, reasoningEfforts: ['low', 'high', 'xhigh'] },
    })

    expect(caps).not.toBeUndefined()
    expect(caps?.efforts.length).toBeGreaterThan(1)
  })

  it('offers no control when the server reported none', () => {
    const caps = laneReasoningCapabilities(row(), {
      'row-1': { model: 'q', present: true, contextWindow: null, reasoningEfforts: [] },
    })

    expect(caps).toEqual(noReasoningEffort)
  })

  it('stands aside when nobody measured, rather than claiming none', () => {
    // Undefined lets the caller fall through to its other sources; `noReasoningEffort`
    // would be a verdict this module has no grounds for.
    expect(laneReasoningCapabilities(row(), undefined)).toBeUndefined()
  })

  it('stands aside for a row the lane does not serve', () => {
    const facts = { 'row-1': { model: 'q', present: true, contextWindow: null, reasoningEfforts: ['high'] } }

    expect(laneReasoningCapabilities(row('openai'), facts)).toBeUndefined()
  })
})

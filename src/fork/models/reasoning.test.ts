/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import { noReasoningEffort } from '@shared/reasoning-effort'
import type { ReasoningAnswer } from './discovery'
import { toReasoningCapabilities } from './reasoning'

describe('toReasoningCapabilities', () => {
  const levels = (...names: string[]): ReasoningAnswer => ({ kind: 'levels', levels: names })

  it('reads off/on as the toggle the selector already draws', () => {
    expect(toReasoningCapabilities(levels('off', 'on'))).toEqual({ kind: 'toggle', efforts: ['none', 'high'] })
  })

  it('keeps a named ladder, lowest first', () => {
    expect(toReasoningCapabilities(levels('high', 'low', 'medium')).efforts).toEqual(['low', 'medium', 'high'])
  })

  it('drops a level the shared list does not carry', () => {
    expect(toReasoningCapabilities(levels('low', 'ludicrous')).efforts).toEqual(['low'])
  })

  it.each([[{ kind: 'absent' } as const], [{ kind: 'unknown' } as const]])(
    'renders %o as no reasoning control',
    (answer) => {
      // the smallest honest menu. "The server did not say" is not a licence to invent one
      expect(toReasoningCapabilities(answer)).toEqual(noReasoningEffort)
    },
  )

  it('renders levels it can make nothing of as no control, not as an empty ladder', () => {
    expect(toReasoningCapabilities(levels('ludicrous', 'plaid'))).toEqual(noReasoningEffort)
  })

  it('never produces a token budget', () => {
    // upstream's own rule: read native effort support, never a lossy preset map.
    // llama.cpp's low/medium/high IS such a map — 512/2048/8192 thinking tokens.
    expect(JSON.stringify(toReasoningCapabilities(levels('low', 'medium', 'high')))).not.toContain('budget')
  })
})

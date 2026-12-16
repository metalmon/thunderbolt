/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'

import { pickPreferredModel } from './preferred-model'

const models = [{ id: 'weak' }, { id: 'strong' }] as const

describe('pickPreferredModel', () => {
  it('prefers the model the deployment named over the first in the list', () => {
    expect(pickPreferredModel(models, null, 'strong')?.id).toBe('strong')
  })

  it('still falls back to the first model when nothing is published', () => {
    expect(pickPreferredModel(models, null, null)?.id).toBe('weak')
  })

  it('keeps the human choice above the deployment', () => {
    expect(pickPreferredModel(models, 'weak', 'strong')?.id).toBe('weak')
  })

  it('falls back when the published id names nothing in the list', () => {
    expect(pickPreferredModel(models, null, 'gone')?.id).toBe('weak')
  })

  it('answers undefined for an empty list rather than throwing', () => {
    expect(pickPreferredModel([], null, 'strong')).toBeUndefined()
  })
})

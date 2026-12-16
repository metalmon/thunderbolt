/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'

import { defaultModelId } from '@shared/defaults/models'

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

  /* The bundled constant is the LAST word before name order, exactly as it is in
   * `getSelectedModelQuery`. Dropping this tier is how the memory screen and the chat
   * come to disagree about the default on a build whose bundled catalog is not empty
   * — a disagreement nobody reports, because each screen looks right on its own. */
  it('falls back to the bundled default before the first in the list', () => {
    const withBundled = [{ id: 'aaa-sorts-first' }, { id: defaultModelId }]

    expect(pickPreferredModel(withBundled, null, null)?.id).toBe(defaultModelId)
  })

  it('answers undefined for an empty list rather than throwing', () => {
    expect(pickPreferredModel([], null, 'strong')).toBeUndefined()
  })
})

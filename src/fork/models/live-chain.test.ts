/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import { noReasoningEffort } from '@shared/reasoning-effort'
import live from './fixtures/lmstudio-live-stand.json'
import { createLocalDiscovery } from './local-discovery'
import { toReasoningCapabilities } from './reasoning'

/**
 * The whole chain over one real `/api/v1/models` body, captured from the stand on
 * 2026-12-01. Written because a reasoning control was reported on models the server says
 * nothing about, and reasoning from the code was not settling it: this runs the same path
 * the selector runs, on the same bytes the server sends.
 */
const base = 'http://192.168.88.241:1234/v1'
const discovery = () => createLocalDiscovery()('lmstudio', base, { get: async () => live })

describe('the stand, end to end', () => {
  it('offers a control only for the model the server says can think', async () => {
    const found = await discovery()

    expect(toReasoningCapabilities(found.reasoning('qwen/qwen3.5-4b'))).toEqual({
      kind: 'toggle',
      efforts: ['none', 'high'],
    })
    expect(toReasoningCapabilities(found.reasoning('qwen3.5-4b'))).toEqual(noReasoningEffort)
    expect(toReasoningCapabilities(found.reasoning('qwen3.5-4b-mtp'))).toEqual(noReasoningEffort)
  })

  it('answers nothing for a model id this server never listed', async () => {
    const found = await discovery()

    expect(toReasoningCapabilities(found.reasoning('qwen3.5-4b-typo'))).toEqual(noReasoningEffort)
  })

  it('reads each window the server reports', async () => {
    const found = await discovery()

    // the loaded instance wins over the ceiling: this capture has 4B loaded at 65536
    // while the model's maximum is 262144, and a budget sized on the maximum would
    // overshoot fourfold
    expect(found.contextWindow('qwen/qwen3.5-4b')).toBe(65536)
    // nothing loaded, so the maximum is all the server offers
    expect(found.contextWindow('zai-org/glm-4.7-flash')).toBe(202752)
  })
})

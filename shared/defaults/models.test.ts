/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, test } from 'bun:test'
import { hashValues } from '../lib/hash'
import {
  defaultModelDeepSeekV41Flash,
  defaultModelGlm53,
  defaultModelImageSupport,
  defaultModelKimiK31Pro,
  defaultModelOpus55,
  defaultModels,
  defaultModelsVersion,
  hashModel,
  isKnownToReadImages,
  type ImageSupportLineup,
  type ImageSupportModel,
  staticImageSupport,
} from './models'

/**
 * Snapshot pinning the shipped defaults to their declared version. When you
 * change any default model (add/remove/edit/reorder), this test fails.
 *
 * Fix it in this order:
 *   1. Bump `defaultModelsVersion` in `shared/defaults/models.ts`.
 *   2. Update `expected` below to match the actual values from the failure.
 *
 * The version is the ordering signal reconcile uses to decide who owns the
 * newest defaults across devices (THU-637). Changing defaults without bumping
 * the version breaks that ordering silently.
 *
 * Fork note: `defaultModels` is EMPTY — the free-tier OpenRouter entry was removed
 * for the closed-perimeter pilot (see the header on `defaultModels` in models.ts),
 * so the loops below iterate nothing by design. The upstream Opus 5 / GLM
 * rows stay exported for automations/eval but are intentionally absent here.
 */
const computeSnapshotHash = () =>
  defaultModels.map((model, index) => `${index}:${model.id}:${hashModel(model)}`).join('|')

// `hashModel` deliberately hashes only user-editable fields (it drives the
// user-edit detection in reconciliation), so it is blind to metadata like
// `vendor`, `description` and image support. Hash those separately here so a
// metadata-only defaults change still trips the snapshot and gets its version bump.
const computeMetadataHash = () =>
  defaultModels
    .map(
      (model, index) =>
        `${index}:${hashValues([model.vendor, model.description, defaultModelImageSupport[model.id] ?? null])}`,
    )
    .join('|')

const expected = {
  version: 11,
  // Empty: this fork ships no models (see the header on `defaultModels`). Both
  // hashes are the join of an empty list, and that is still the guard — a model
  // reappearing in the bundle without a version bump fails here.
  hash: '',
  metadataHash: '',
}

describe('defaultModels version snapshot', () => {
  test('version and content are in sync — read the file header if this fails', () => {
    expect({
      version: defaultModelsVersion,
      hash: computeSnapshotHash(),
      metadataHash: computeMetadataHash(),
    }).toEqual(expected)
  })

  test('ships complete public presentation metadata for every managed model', () => {
    for (const model of defaultModels) {
      expect(model.name).not.toBe('')
      expect(model.description).not.toBeNull()
      expect(model.vendor).not.toBeNull()
      expect(model.contextWindow).toBeGreaterThan(0)
    }
  })

  test('declares image support for every shipped default (the CLI can’t detect it)', () => {
    for (const model of defaultModels) {
      expect({ model: model.model, support: defaultModelImageSupport[model.id] }).toEqual({
        model: model.model,
        support: expect.stringMatching(/^(supported|unsupported)$/),
      })
    }
  })
})

describe('staticImageSupport', () => {
  const model = (overrides: Partial<ImageSupportModel>): ImageSupportModel => ({
    provider: 'custom',
    model: 'llava',
    url: 'http://localhost:11434/v1',
    vendor: null,
    ...overrides,
  })

  // Fork: `defaultModels` is empty, so this lineup carries no rows at all — the
  // answers below come from the known-models floor inside `staticImageSupport`,
  // which is exactly what must keep working when nothing is bundled.
  const bundled: ImageSupportLineup = { data: defaultModels, imageSupport: defaultModelImageSupport }

  test('answers for the shipped defaults from their declarations', () => {
    expect(staticImageSupport(defaultModelOpus55, bundled)).toBe('supported')
    expect(staticImageSupport(defaultModelDeepSeekV41Flash, bundled)).toBe('supported')
    expect(staticImageSupport(defaultModelGlm53, bundled)).toBe('unsupported')
    expect(staticImageSupport(defaultModelKimiK31Pro, bundled)).toBe('supported')
  })

  test('falls through to the other rules for a lineup row without a declaration', () => {
    const undeclared = { ...defaultModelOpus55, id: 'undeclared-default', model: 'opus-6' }
    const server: ImageSupportLineup = { data: [...defaultModels, undeclared], imageSupport: defaultModelImageSupport }
    expect(staticImageSupport(undeclared, server)).toBe('supported')
  })

  test('answers for a default only a newer server lineup knows', () => {
    const serverOnly = { ...defaultModelDeepSeekV41Flash, id: 'server-only-default', model: 'kimi-k3' }
    const server: ImageSupportLineup = {
      data: [...defaultModels, serverOnly],
      imageSupport: { ...defaultModelImageSupport, [serverOnly.id]: 'supported' },
    }
    expect(staticImageSupport(serverOnly, server)).toBe('supported')
    expect(staticImageSupport(serverOnly, bundled)).toBeUndefined()
  })

  test('applies a default’s declaration to any row on the same provider and model', () => {
    // A user-added Tinfoil row (personal key, no vendor) serving the same upstream model.
    expect(staticImageSupport(model({ provider: 'tinfoil', model: 'glm-5-3', url: null }), bundled)).toBe('unsupported')
  })

  test('treats every native Anthropic model as reading images', () => {
    expect(staticImageSupport(model({ provider: 'anthropic', model: 'claude-sonnet-5', url: null }), bundled)).toBe(
      'supported',
    )
  })

  test('treats other Thunderbolt-hosted models from vision vendors as reading images', () => {
    expect(staticImageSupport(model({ provider: 'thunderbolt', model: 'gpt-5', vendor: 'openai' }), bundled)).toBe(
      'supported',
    )
  })

  test('isKnownToReadImages sends images only on a known "supported"', () => {
    expect(isKnownToReadImages(defaultModelDeepSeekV41Flash, bundled)).toBe(true)
    expect(isKnownToReadImages(defaultModelGlm53, bundled)).toBe(false)
    expect(isKnownToReadImages(model({}), bundled)).toBe(false)
  })

  test('leaves everything else to detection', () => {
    expect(staticImageSupport(model({}), bundled)).toBeUndefined()
    expect(
      staticImageSupport(model({ provider: 'thunderbolt', model: 'glm', vendor: 'zhipu' }), bundled),
    ).toBeUndefined()
    // A vendor only vouches for models Thunderbolt hosts; Tinfoil serves text-only models from vision vendors.
    expect(
      staticImageSupport(model({ provider: 'tinfoil', model: 'gpt-oss-120b', vendor: 'openai' }), bundled),
    ).toBeUndefined()
  })
})

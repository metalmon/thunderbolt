/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { describe, expect, it } from 'bun:test'
import { isPiModelCandidate, supportsPiCompaction } from '@/acp/built-in-model-support'
import { isLocalEndpoint } from '@/hooks/use-model-connection-test'
import { modelKeyDestination } from '@/lib/credential-destination'
import { providerRequiresApiKey, providerRequiresUrl } from '@/settings/models/model-policy'
import type { Model } from '@/types'
import { localModelProviders } from './local-providers'

/**
 * A keyless local endpoint is first-class, and that claim is only as good as the gates
 * that could refuse one. Every one of these is a place where upstream exempts `custom`;
 * each was found the hard way, one per binary, before this file existed.
 *
 * `providerCredentialConnected` and the save path are pinned in `providers/registry.test.ts`
 * against a real database; these are the pure predicates.
 */
describe.each(localModelProviders)('%s needs no API key', (provider) => {
  const model = { provider, model: 'probe', url: 'http://localhost:1234/v1', toolUsage: 1 } as Model

  it('is not painted as needing configuration', () => {
    expect(providerRequiresApiKey(provider)).toBe(false)
  })

  it('does require an address', () => {
    expect(providerRequiresUrl(provider)).toBe(true)
  })

  it('is eligible for Pi at all — without this, auto-summarisation never runs', () => {
    expect(isPiModelCandidate(model)).toBe(true)
  })

  it('reaches Pi compaction with an address alone', () => {
    expect(supportsPiCompaction(model)).toBe(true)
  })

  it('is refused by Pi compaction with no address at all', () => {
    expect(supportsPiCompaction({ ...model, url: null } as Model)).toBe(false)
  })

  it('names its key destination by URL, so a key cannot travel to another endpoint', () => {
    // the provider name alone would let a key saved for one server reach another
    expect(modelKeyDestination(model)).not.toBe(provider)
    expect(modelKeyDestination(model)).toBe(modelKeyDestination({ ...model, model: 'other' } as Model))
    expect(modelKeyDestination(model)).not.toBe(
      modelKeyDestination({ ...model, url: 'http://192.168.1.9:1234/v1' } as Model),
    )
  })

  it('counts as a local endpoint, so a cold model load is not read as a timeout', () => {
    expect(isLocalEndpoint({ provider, url: 'http://localhost:1234/v1' })).toBe(true)
    expect(isLocalEndpoint({ provider, url: 'http://192.168.88.241:1234/v1' })).toBe(true)
  })

  it('is not a local endpoint when it points at the public internet', () => {
    expect(isLocalEndpoint({ provider, url: 'https://api.example.com/v1' })).toBe(false)
  })

  it('is not a local endpoint when the address is unusable', () => {
    expect(isLocalEndpoint({ provider, url: 'not a url' })).toBe(false)
    expect(isLocalEndpoint({ provider, url: null })).toBe(false)
  })
})

describe('the providers that still need a key', () => {
  it.each([['openai'], ['anthropic'], ['openrouter'], ['tinfoil']] as const)('%s is unchanged', (provider) => {
    expect(providerRequiresApiKey(provider)).toBe(true)
  })

  it('leaves a custom model exactly as it was', () => {
    expect(providerRequiresApiKey('custom')).toBe(false)
    expect(modelKeyDestination({ provider: 'custom', url: 'http://localhost:1234/v1' } as Model)).not.toBe('custom')
  })
})

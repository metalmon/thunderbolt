/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { getDb } from '@/db/database'
import { getProviderConnections, saveProviderConnection } from '@/dal/provider-connections'
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from '@/dal/test-utils'
import { getProviderAccountUrl } from './account-url'
import { getProviderDefinition, providerDefinitions } from './registry'
import { providerTypes, type ProviderType } from './types'

beforeAll(setupTestDatabase)
afterAll(teardownTestDatabase)
beforeEach(resetTestDatabase)

describe('local inference providers', () => {
  it.each([
    ['llamacpp', 'llama.cpp', 'http://localhost:8080/v1'],
    ['lmstudio', 'LM Studio', 'http://localhost:1234/v1'],
  ] as const)('%s is a keyless, url-required models provider', (id, name, defaultUrl) => {
    const definition = getProviderDefinition(id)

    expect(definition).toMatchObject({ id, name, defaultUrl, oauth: false, requiresUrl: true })
    expect(definition.capabilities).toEqual(['models'])
  })

  it.each([['llamacpp'], ['lmstudio']] as const)('%s has no account page', (provider) => {
    // a local endpoint is not an account; it has no dashboard to open
    expect(getProviderAccountUrl({ provider, authMethod: 'api_key', url: 'http://localhost:8080/v1' })).toBeNull()
  })

  it('offers both in the registry', () => {
    const ids = providerDefinitions.map(({ id }) => id)

    expect(ids).toContain('llamacpp')
    expect(ids).toContain('lmstudio')
  })
})

describe('the registry', () => {
  it('defines every provider type exactly once', () => {
    // getProviderDefinition throws on a missing id, so a new type without a definition
    // only surfaces where it is first used
    expect(providerDefinitions.map(({ id }) => id).sort()).toEqual([...providerTypes].sort())
  })

  it('gives every url-required provider something to start from or nothing at all', () => {
    for (const definition of providerDefinitions) {
      if (definition.defaultUrl !== undefined) {
        expect(() => new URL(definition.defaultUrl!)).not.toThrow()
      }
    }
  })

  it('throws on an unknown provider rather than answering undefined', () => {
    expect(() => getProviderDefinition('nope' as ProviderType)).toThrow('Unknown provider: nope')
  })
})

describe('a keyless local connection', () => {
  it('counts as connected without credentials, as a custom one does', async () => {
    const db = getDb()
    const id = await saveProviderConnection(db, {
      provider: 'lmstudio',
      name: 'Stand',
      authMethod: 'api_key',
      url: 'http://localhost:1234/v1',
      credentials: { apiKey: '' },
    })

    const [connection] = (await getProviderConnections(db)).filter((row) => row.id === id)
    expect(connection).toMatchObject({ provider: 'lmstudio', connected: true, url: 'http://localhost:1234/v1' })
  })

  it('still refuses a keyless connection for a provider that needs one', async () => {
    expect(
      saveProviderConnection(getDb(), {
        provider: 'openai',
        name: 'No key',
        authMethod: 'api_key',
        credentials: { apiKey: '' },
      }),
    ).rejects.toThrow('Provider credentials are required')
  })
})

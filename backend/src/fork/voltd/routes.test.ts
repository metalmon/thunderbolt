/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Route-level tests for the voltd issuer surface. Following
 * backend/docs/testing.md: DI for the `Auth` mock, no module mocks, no DB (these
 * routes touch neither).
 */

import type { Auth } from '@/auth/elysia-plugin'
import { getRegisteredProviders, resetAgentProvidersForTesting } from '@/agents/discovery'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Elysia } from 'elysia'
import { exportPKCS8, exportSPKI, generateKeyPair } from 'jose'
import { createVoltdRoutes, voltdDisabledReason } from './routes'
import { voltdMaxTokenTtlSeconds, type VoltdTokenConfig } from './token'

const keys = await generateKeyPair('ES256', { extractable: true })
const issuer = 'https://backend.volt.example/v1'

const config: VoltdTokenConfig = {
  issuer,
  audience: 'volt',
  privateKeyPem: await exportPKCS8(keys.privateKey),
  publicKeyPem: await exportSPKI(keys.publicKey),
  ttlSeconds: voltdMaxTokenTtlSeconds,
}

const buildAuth = (): Auth =>
  ({
    api: { getSession: () => Promise.resolve({ user: { id: 'user-1', isAnonymous: false }, session: {} }) },
  }) as unknown as Auth

const buildApp = async (overrides: Partial<VoltdTokenConfig> | null = {}, gatewayUrl = ''): Promise<Elysia> => {
  const routes = await createVoltdRoutes({
    auth: buildAuth(),
    config: overrides === null ? null : { ...config, ...overrides },
    gatewayUrl,
  })
  return new Elysia().use(routes) as unknown as Elysia
}

const get = (app: Elysia, path: string) => app.handle(new Request(`https://backend.volt.example${path}`))

describe('voltd issuer routes', () => {
  beforeEach(() => resetAgentProvidersForTesting())
  afterEach(() => resetAgentProvidersForTesting())

  it('publishes a discovery document whose issuer matches the tokens it signs', async () => {
    const body = await (await get(await buildApp(), '/.well-known/openid-configuration')).json()
    expect(body).toEqual({ issuer, jwks_uri: `${issuer}/voltd/jwks` })
  })

  it('serves a JWKS without private key material', async () => {
    const body = await (await get(await buildApp(), '/voltd/jwks')).json()
    expect(body.keys).toHaveLength(1)
    expect(body.keys[0].d).toBeUndefined()
    expect(body.keys[0].kid).toBeTruthy()
  })

  it('lets the gateway re-read discovery and JWKS after a key rotation', async () => {
    const app = await buildApp()
    for (const path of ['/.well-known/openid-configuration', '/voltd/jwks']) {
      expect((await get(app, path)).headers.get('cache-control')).toBe('public, max-age=300')
    }
  })

  // The backend mints and consumes the gateway token itself, so a client-facing
  // mint route would be surface nothing uses.
  it('exposes no token-minting route', async () => {
    expect((await get(await buildApp(), '/voltd/token')).status).toBe(404)
  })

  it('exposes no routes at all when the deployment has no signing key', async () => {
    const app = await buildApp(null)
    for (const path of ['/.well-known/openid-configuration', '/voltd/jwks']) {
      expect((await get(app, path)).status).toBe(404)
    }
  })

  it('registers the agent provider when a gateway is configured', async () => {
    await buildApp({}, 'wss://gateway.internal:8443/acp')
    expect(getRegisteredProviders().map((p) => p.id)).toContain('voltd')
  })

  it('registers no provider without a gateway', async () => {
    await buildApp({}, '')
    expect(getRegisteredProviders()).toHaveLength(0)
  })

  it('registers no provider for a cleartext gateway outside loopback', async () => {
    await buildApp({}, 'ws://gateway.internal:8443/acp')
    expect(getRegisteredProviders()).toHaveLength(0)
  })
})

/*
 * ⚠ Everything voltd — the issuer surface AND the agent provider — hangs off one
 * `if` on the signing keys. Lose the keys and the deployment keeps answering
 * `/v1/agents` with 200 and an empty list, which DELETES the agent rows on every
 * device. Nothing said a word.
 *
 * 16.12 that is exactly what happened on the stand: a `docker compose` run that
 * named only the base file dropped the overlay carrying
 * VOLTD_JWT_PRIVATE_KEY_FILE and the key mount. The gateway was healthy, its
 * roster held four agents, and three people looked in the wrong places for an
 * afternoon.
 *
 * A gateway URL without keys is a half-configured deployment, and that is worth
 * saying out loud. Keys without a URL is not: the issuer surface alone is a
 * legitimate way to run.
 */
describe('voltdDisabledReason', () => {
  it('says nothing when both the keys and the gateway are configured', () => {
    expect(voltdDisabledReason({ hasKeys: true, gatewayUrl: 'wss://g/acp' })).toBeNull()
  })

  it('says nothing when neither is configured — voltd is simply off here', () => {
    expect(voltdDisabledReason({ hasKeys: false, gatewayUrl: '' })).toBeNull()
  })

  it('complains when a gateway is named but the signing keys are missing', () => {
    const reason = voltdDisabledReason({ hasKeys: false, gatewayUrl: 'wss://g/acp' })

    expect(reason).toContain('VOLTD_JWT_PRIVATE_KEY_FILE')
    expect(reason).toContain('agents')
  })
})

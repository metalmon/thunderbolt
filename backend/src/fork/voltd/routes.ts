/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The issuer surface a voltd gateway needs in order to accept
 * Thunderbolt users without pairing codes:
 *
 * - `GET /.well-known/openid-configuration` — discovery, read by voltd
 * - `GET /voltd/jwks` — our public key, read by voltd
 * - `WS  /voltd/ws?agent=<alias>` — the ACP relay (see `relay.ts`)
 *
 * It also registers the agent provider, so the gateway's agents appear in
 * `GET /agents` — the same construction-time side effect `createHaystackRoutes`
 * uses for its own provider.
 *
 * There is deliberately no `/voltd/token` route. The contract defines one for a
 * client that dials the gateway itself, but here the backend mints and consumes
 * the token server-side, so exposing it would be surface nothing uses.
 *
 * Mounted on the app root, which carries the `/v1` prefix, so the issuer is
 * `${BETTER_AUTH_URL}/v1` — the same origin and path the client already uses as
 * `cloudUrl`. Keeping them identical matters: voltd compares `iss` to its own
 * configured issuer byte for byte.
 *
 * Discovery and JWKS are machine-to-machine and arrive without `X-App-Version`, so
 * their prefixes must stay in `appVersionExemptPrefixes` or they 426 the moment
 * a deployment sets `MIN_APP_VERSION`.
 *
 * Inert until configured: with no signing key the plugin exposes no routes at
 * all, so this can ship ahead of any deployment that uses it.
 */

import { registerAgentProvider } from '@/agents/discovery'
import type { Auth } from '@/auth/elysia-plugin'
import { safeErrorHandler } from '@/middleware/error-handling'
import type { User } from '@shared/types/auth'
import type { ObservabilityRecorder } from '@/proxy/observability'
import { createStandaloneLogger } from '@/config/logger'
import { getSettings } from '@/config/settings'
import { Elysia, type AnyElysia } from 'elysia'
import { createVoltdAgentProvider } from './provider'
import { createVoltdRelayRoutes } from './relay'
import { createVoltdTokenService, readVoltdTokenConfig, type VoltdTokenConfig, type VoltdTokenService } from './token'

export type CreateVoltdRoutesOptions = {
  auth: Auth
  /** Test seam — production reads the environment. */
  config?: VoltdTokenConfig | null
  /** Test seam — production builds the service from `config`. */
  service?: VoltdTokenService
  /** Gateway ACP endpoint. Production reads `VOLTD_URL`. */
  gatewayUrl?: string
  /** Test seam for the relay's upstream socket. */
  wsFactory?: (url: string, protocols: string[]) => WebSocket
  /** Per-connection telemetry for the relay — the universal proxy's recorder. */
  observability?: ObservabilityRecorder
}

/**
 * Builds the voltd routes and registers the agent provider, or a plugin with no
 * routes when the deployment has no signing key configured.
 *
 * @param options - auth plugin, gateway URL, plus test seams
 */
/**
 * Why voltd is off, or null when being off is a deliberate state.
 *
 * ⚠ Everything voltd hangs off one `if` on the signing keys: the issuer surface
 * and, because the registration is a side effect of building these routes, the
 * agent provider with it. Without the provider `/v1/agents` still answers 200
 * with an empty list — and that answer DELETES the agent rows on every device.
 *
 * 16.12 a `docker compose` run naming only the base file dropped the overlay
 * that carries VOLTD_JWT_PRIVATE_KEY_FILE and mounts the keys. The gateway was
 * healthy and its roster held four agents; the deployment lost them without a
 * word in any log at either end.
 *
 * A gateway named without keys is half-configured and says so. Keys without a
 * gateway is not a fault: serving the issuer surface alone is a legitimate way
 * to run, and so is having neither.
 */
export const voltdDisabledReason = ({ hasKeys, gatewayUrl }: { hasKeys: boolean; gatewayUrl: string }): string | null =>
  !hasKeys && gatewayUrl.trim()
    ? `VOLTD_URL names a gateway but no signing key is configured, so no agents will be offered and any already on a device will be removed. Set VOLTD_JWT_PRIVATE_KEY_FILE and VOLTD_JWT_PUBLIC_KEY_FILE (scripts/gen-voltd-keys writes both; the compose overlay mounts them).`
    : null

export const createVoltdRoutes = async (options: CreateVoltdRoutesOptions): Promise<AnyElysia> => {
  const base = new Elysia({ name: 'voltd-routes' }).onError(safeErrorHandler)
  const config = options.config === undefined ? readVoltdTokenConfig() : options.config
  if (!config && !options.service) {
    const reason = voltdDisabledReason({
      hasKeys: false,
      gatewayUrl: options.gatewayUrl ?? process.env.VOLTD_URL ?? '',
    })
    if (reason) createStandaloneLogger(getSettings()).warn({}, `voltd is disabled: ${reason}`)
    return base
  }

  const service = options.service ?? (await createVoltdTokenService(config as VoltdTokenConfig))
  const gatewayUrl = options.gatewayUrl ?? process.env.VOLTD_URL ?? ''

  // Construction-time side effect, mirroring createHaystackRoutes. Null when no
  // usable gateway is configured, so the registry is untouched on deployments
  // that only want the issuer surface.
  const provider = createVoltdAgentProvider({
    service,
    gatewayUrl,
    resolveUser: async (request) => {
      const session = await options.auth.api.getSession({ headers: request.headers })
      return (session?.user as User | undefined) ?? null
    },
  })
  if (provider) registerAgentProvider(provider)

  return base
    .get('/.well-known/openid-configuration', ({ set }) => {
      // Short, not immutable: a key rotation must reach the gateway without an
      // operator having to restart it.
      set.headers['cache-control'] = 'public, max-age=300'
      return { issuer: service.issuer, jwks_uri: `${service.issuer}/voltd/jwks` }
    })
    .get('/voltd/jwks', ({ set }) => {
      set.headers['cache-control'] = 'public, max-age=300'
      return service.jwks
    })
    .use(
      createVoltdRelayRoutes({
        auth: options.auth,
        service,
        gatewayUrl,
        wsFactory: options.wsFactory,
        observability: options.observability,
      }),
    )
}

/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * The managed lane: the deployment's own model, with the key held on the server.
 *
 * A perimeter deployment serves one model of its own and must never hand the
 * key to a client, so the client talks to our backend and the backend attaches
 * the key (`backend/src/fork/openrouter/routes.ts`). The lane fronts an
 * arbitrary OpenAI-compatible gateway — llama.cpp on the same machine, just as
 * readily as a cloud vendor.
 *
 * **Why a provider of our own.** The lane was first built on upstream's
 * `openrouter` provider with `isSystem: 1` as the switch, and that one decision
 * is what put the word «OpenRouter» under a model that has never been
 * anywhere near openrouter.ai — in the picker, in the badge, and in every file a reader
 * opened to find out what the lane was. Upstream's `openrouter` is a real
 * feature of its own (a user's own key, going to openrouter.ai), so it cannot
 * be renamed; the fork's lane simply needed its own name instead of borrowing
 * one. `managed` matches the backend path it talks to.
 *
 * The old shape still works and must: a client installed before this change
 * carries `openrouter` rows with `isSystem: 1`, and its requests go to the
 * `/openrouter` alias. Hence the `path` argument — one lane, two addresses,
 * until those installs are gone.
 */

import { createOpenAICompatible } from '@ai-sdk/openai-compatible'

import type { FetchFn } from '@/lib/proxy-fetch'
import { appVersionHeader } from '@/lib/app-version'
import { getAuthToken } from '@/lib/auth-token'
import { getLocalSetting } from '@/stores/local-settings-store'
import { isSsoMode } from '@/lib/auth-mode'
import { omitDefaultToolChoice } from '@/fork/ai/omit-default-tool-choice'

/** The backend paths the lane answers on. `openrouter` is the legacy alias. */
export type ManagedLanePath = 'managed' | 'openrouter'

/**
 * Absolute base URL for the lane.
 *
 * On the web demo `cloudUrl` is same-origin-relative (e.g. `/v1`); the AI SDK
 * builds request URLs with `new URL()`, which rejects a relative base ("Failed
 * to construct 'URL'"). Desktop's `cloudUrl` is already absolute and passes
 * through untouched.
 */
export const managedLaneBaseUrl = (rawCloudUrl: string, path: ManagedLanePath, origin: string): string => {
  const cloudUrl = URL.canParse(rawCloudUrl) ? rawCloudUrl : new URL(rawCloudUrl, origin).toString().replace(/\/$/, '')
  return `${cloudUrl}/${path}`
}

/**
 * Carry the session to our own backend and nowhere else.
 *
 * SSO web sends cookies; token auth sends the bearer. Both are for the hop to
 * the backend — the key for the upstream gateway is attached on its side.
 *
 * `appVersion` is the version gate's header. The lane addresses our own backend, and
 * `/v1/managed` is not in `appVersionExemptPrefixes`; the gate is fail-closed, so a
 * request without the header is a 426 the moment a deployment sets `MIN_APP_VERSION`.
 * Nothing had ever set it, which is the only reason the lane worked.
 */
const laneFetch = (sso: boolean, token: string | null, appVersion: string | null): FetchFn =>
  Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      const upstreamInit: RequestInit = { ...init, headers }
      if (sso && !token) {
        upstreamInit.credentials = 'include'
        headers.delete('authorization')
      } else if (token) {
        headers.set('Authorization', `Bearer ${token}`)
      }
      if (appVersion) {
        headers.set('X-App-Version', appVersion)
      }
      return fetch(input, upstreamInit)
    },
    // The platform's own `preconnect` takes a URL and returns nothing, so it does not fit
    // `FetchFn`. The app answers the same way for its own fetch (`src/lib/fetch.ts`):
    // nothing was warmed.
    { preconnect: () => Promise.resolve(false) },
  )

/**
 * The provider name the lane registers under.
 *
 * ⚠⚠ It must equal the `provider` value a lane row carries (`managed`), and not for
 * tidiness: the AI SDK keys provider options on `config.provider.split('.')[0]`, while
 * the app keys them on `model.provider`. While this read `volt-managed`, every chosen
 * reasoning effort was dropped between the two with no error at either end — the
 * selector drew and nothing reached the server.
 */
export const managedLaneProviderName = 'managed'

/**
 * What the client puts in the key field. Both clients refuse to build a request
 * without one, and neither value reaches the gateway: `laneFetch` either overwrites
 * the header with the session bearer or deletes it and goes by cookie. The real key
 * is attached on the server.
 */
export const managedLaneKeyPlaceholder = 'volt-managed'

/**
 * The lane as an OpenAI-compatible connection: address, key field, transport.
 *
 * Both engines need the same three things, and for a while only one of them could get
 * them. Pi is where compaction, the harness and the skills live, and it runs a model
 * only if `resolveOpenAiCompatConnection` can resolve one — which for `managed` fell
 * through to `default: return null`. So the perimeter's only models quietly stayed on
 * the legacy pipeline and answered "this model does not support context compaction"
 * while their measured context window showed in the same tooltip.
 *
 * Takes its inputs rather than reading the stores, so the behaviour that matters here
 * — which header leaves the machine — is testable without a browser.
 */
export const managedLaneConnection = (
  ambient: {
    cloudUrl: string
    origin: string
    sso: boolean
    token: string | null
    appVersion?: string | null
  },
  path: ManagedLanePath = 'managed',
) => ({
  baseURL: managedLaneBaseUrl(ambient.cloudUrl, path, ambient.origin),
  apiKey: managedLaneKeyPlaceholder,
  fetch: laneFetch(ambient.sso, ambient.token, ambient.appVersion ?? null),
})

/** The same connection, read off this client's own session. */
export const resolveManagedLaneConnection = (path: ManagedLanePath = 'managed') =>
  managedLaneConnection(
    {
      cloudUrl: getLocalSetting('cloudUrl'),
      origin: window.location.origin,
      sso: isSsoMode(),
      token: getAuthToken(),
      appVersion: appVersionHeader()['X-App-Version'] ?? null,
    },
    path,
  )

/** The language model for a managed-lane row. */
export const createManagedLaneModel = (model: string, path: ManagedLanePath = 'managed') => {
  const connection = resolveManagedLaneConnection(path)
  const lane = createOpenAICompatible({
    name: managedLaneProviderName,
    baseURL: connection.baseURL,
    apiKey: connection.apiKey,
    fetch: connection.fetch,
    // The lane fronts an arbitrary deployment gateway, and not every one of
    // them digests `tool_choice`. Dropping `auto` is a no-op per the spec.
    transformRequestBody: omitDefaultToolChoice,
  })
  return lane(model)
}

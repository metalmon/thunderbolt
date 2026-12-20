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
import { fetch as baseFetch } from '@/lib/fetch'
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
 * ⚠ With neither SSO nor a token (a signed-out client, or one that has not yet
 * acquired one) the inbound header is left as it stands, so the key placeholder
 * does travel. That is the same thing upstream's own `thunderbolt` case does, and
 * it reaches our backend and nowhere else — but it is NOT "the placeholder never
 * leaves", which is what this comment used to claim.
 *
 * ⚠ `baseFetch`, not the global: Pi runs an openai-compat provider by swapping
 * `globalThis.fetch` to the provider's own fetch (`withInjectedFetch` in
 * `shared/agent-core/openai-compat-model.ts`). A bare `fetch(...)` here would be
 * this function calling itself. Today the swap window holds no `await`, so it only
 * works by accident; `baseFetch` is also what routes natively on the desktop.
 */
const laneFetch = (sso: boolean, token: string | null): FetchFn =>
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
      return baseFetch(input, upstreamInit)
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
 *
 * ⚠ The version-gate header is NOT set here. `/v1/managed` is not exempt from the
 * gate and the gate is fail-closed, so the header is required — but sending it
 * obliges the caller to raise the 426 as well, or a below-minimum client just sees
 * the model call fail with no upgrade blocker. Both belong to one wrapper, and that
 * wrapper (`withAppVersionHeader`) lives with the other backend-bound providers in
 * `src/ai/fetch.ts`; the lane's own module cannot import it without a cycle.
 */
export const managedLaneConnection = (
  ambient: { cloudUrl: string; origin: string; sso: boolean; token: string | null },
  path: ManagedLanePath = 'managed',
) => ({
  baseURL: managedLaneBaseUrl(ambient.cloudUrl, path, ambient.origin),
  apiKey: managedLaneKeyPlaceholder,
  fetch: laneFetch(ambient.sso, ambient.token),
})

/** The same connection, read off this client's own session. */
export const resolveManagedLaneConnection = (path: ManagedLanePath = 'managed') =>
  managedLaneConnection(
    {
      cloudUrl: getLocalSetting('cloudUrl'),
      origin: window.location.origin,
      sso: isSsoMode(),
      token: getAuthToken(),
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

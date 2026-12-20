/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, test } from 'bun:test'

import { createOpenAICompatible } from '@ai-sdk/openai-compatible'

import { managedLaneBaseUrl, managedLaneConnection, managedLaneProviderName } from './managed-lane'

describe('managedLaneBaseUrl', () => {
  test('desktop carries an absolute cloudUrl through', () => {
    expect(managedLaneBaseUrl('https://backend.volt.oktaplus.ru/v1', 'managed', 'http://tauri.localhost')).toBe(
      'https://backend.volt.oktaplus.ru/v1/managed',
    )
  })

  test("the web demo's same-origin cloudUrl is resolved, not handed to new URL() as a base", () => {
    expect(managedLaneBaseUrl('/v1', 'managed', 'https://demo.example')).toBe('https://demo.example/v1/managed')
  })

  test('the legacy path stays reachable for clients installed before the rename', () => {
    expect(managedLaneBaseUrl('https://x/v1', 'openrouter', 'https://x')).toBe('https://x/v1/openrouter')
  })
})

/*
 * The SDK keys provider options on `config.provider.split('.')[0]`, while the app keys
 * them on `model.provider` — which for a lane row is `managed`. The two were
 * `volt-managed` and `managed`, so a chosen reasoning effort was dropped on the floor
 * with no error at either end: the selector drew, and nothing reached the server.
 */
describe('the key provider options actually arrive under', () => {
  /** The SDK's own derivation, read off a real provider rather than restated here. */
  const optionsKey = (name: string): string =>
    createOpenAICompatible({ name, baseURL: 'https://example.invalid/v1' })('m').provider.split('.')[0]

  test('is the provider value a lane row carries', () => {
    // `fetch.ts` keys provider options on `model.provider`, which for a lane row is
    // `managed`. If these two ever disagree the options are dropped in silence.
    expect(optionsKey(managedLaneProviderName)).toBe('managed')
  })

  test('would not have been, under the old name', () => {
    expect(optionsKey('volt-managed')).not.toBe('managed')
  })
})

/*
 * The lane as a connection, which is what lets Pi's engine run a managed row.
 *
 * Pi is where compaction and the harness live; a provider whose connection cannot be
 * resolved falls back to the legacy pipeline, and compaction there answers "this model
 * does not support context compaction". The lane had no connection of its own, so the
 * perimeter's only models sat on the wrong side of that line while their measured
 * context window showed in the same tooltip.
 */
const read = async (response: Promise<Response>) => await response

/** Capture what the lane hands the network, without touching it. */
const withCapturedFetch = async (run: () => Promise<unknown>) => {
  const calls: { init: RequestInit | undefined }[] = []
  const original = globalThis.fetch
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ init })
      return new Response('{}')
    },
    { preconnect: original.preconnect },
  ) as typeof fetch
  try {
    await run()
  } finally {
    globalThis.fetch = original
  }
  return calls
}

describe('managedLaneConnection', () => {
  test('addresses our own backend and carries a key both clients will accept', () => {
    const connection = managedLaneConnection({
      cloudUrl: 'https://ai.metall.com/v1',
      origin: 'http://tauri.localhost',
      sso: true,
      token: null,
    })
    expect(connection.baseURL).toBe('https://ai.metall.com/v1/managed')
    // Pi and the AI SDK both refuse to build a request without one; it never leaves.
    expect(connection.apiKey.length).toBeGreaterThan(0)
  })

  test('under SSO it goes by cookie and drops whatever key the client put in the header', async () => {
    const connection = managedLaneConnection({
      cloudUrl: '/v1',
      origin: 'https://demo.example',
      sso: true,
      token: null,
    })
    const calls = await withCapturedFetch(() =>
      read(
        connection.fetch('https://demo.example/v1/managed/chat/completions', {
          headers: { authorization: 'Bearer unused' },
        }),
      ),
    )
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBeNull()
    expect(calls[0].init?.credentials).toBe('include')
  })

  test('with a token it overwrites the header with the session bearer', async () => {
    const connection = managedLaneConnection({
      cloudUrl: '/v1',
      origin: 'https://demo.example',
      sso: false,
      token: 'session-token',
    })
    const calls = await withCapturedFetch(() =>
      read(
        connection.fetch('https://demo.example/v1/managed/chat/completions', {
          headers: { authorization: 'Bearer volt-managed' },
        }),
      ),
    )
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer session-token')
  })

  test('the legacy alias stays addressable for clients installed before the rename', () => {
    expect(
      managedLaneConnection({ cloudUrl: '/v1', origin: 'https://x', sso: false, token: 't' }, 'openrouter').baseURL,
    ).toBe('https://x/v1/openrouter')
  })
})

/*
 * The version gate is fail-closed and `/v1/managed` is not in `appVersionExemptPrefixes`,
 * so the lane does need `X-App-Version`. It is NOT set here on purpose: sending it
 * obliges the sender to raise the 426 too, and both halves live in one wrapper
 * (`withAppVersionHeader`, applied by the `managed` case in `src/ai/fetch.ts`). A
 * first attempt set the header here and left the 426 unhandled — a below-minimum
 * client would have watched the model call fail with no upgrade blocker.
 */
describe('what the lane itself does NOT do', () => {
  test('leaves the version-gate header to the wrapper that also raises the 426', async () => {
    const connection = managedLaneConnection({ cloudUrl: '/v1', origin: 'https://x', sso: false, token: 't' })
    const calls = await withCapturedFetch(() => connection.fetch('https://x/v1/managed/chat/completions'))
    expect(new Headers(calls[0].init?.headers).has('x-app-version')).toBe(false)
  })
})

/*
 * Signed out, or not yet holding a token: neither branch fires, so the inbound header
 * is left as it stands and the key placeholder does travel. Only to our own backend,
 * and upstream's `thunderbolt` case behaves the same — but the lane's own comment used
 * to claim the placeholder never leaves, and it does.
 */
test('with neither SSO nor a token the placeholder is left where the client put it', async () => {
  const connection = managedLaneConnection({ cloudUrl: '/v1', origin: 'https://x', sso: false, token: null })
  const calls = await withCapturedFetch(() =>
    connection.fetch('https://x/v1/managed/chat/completions', {
      headers: { authorization: 'Bearer volt-managed' },
    }),
  )
  expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer volt-managed')
  expect(calls[0].init?.credentials).toBeUndefined()
})

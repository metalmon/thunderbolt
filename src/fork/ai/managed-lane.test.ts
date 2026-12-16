/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, test } from 'bun:test'

import { createOpenAICompatible } from '@ai-sdk/openai-compatible'

import { managedLaneBaseUrl, managedLaneProviderName } from './managed-lane'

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

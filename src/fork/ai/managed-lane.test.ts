/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, test } from 'bun:test'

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
describe('the lane name provider options are keyed on', () => {
  test('matches the provider value a lane row carries', () => {
    expect(`${managedLaneProviderName}.chat`.split('.')[0]).toBe('managed')
  })

  test('the old name would not have matched, which is what made the selector dead', () => {
    expect('volt-managed.chat'.split('.')[0]).not.toBe('managed')
  })
})

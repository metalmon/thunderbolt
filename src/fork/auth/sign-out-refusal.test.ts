/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

import { describe, expect, it } from 'bun:test'
import { signOutWasRefused } from './sign-out-refusal'

describe('signOutWasRefused', () => {
  it('treats an answered status as a refusal', () => {
    // Upstream's own test drives a 500 and expects the sign-out to stay blocked.
    expect(signOutWasRefused({ message: 'Server error', status: 500, statusText: 'Internal Server Error' })).toBe(true)
    expect(signOutWasRefused({ status: 401 })).toBe(true)
  })

  it('does not call a throw from fetch a refusal', () => {
    // What a dead backend actually produces: `fetch` rejects with a TypeError and
    // nothing else when it cannot reach the host — `TypeError: Failed to fetch`.
    expect(signOutWasRefused(new TypeError('Failed to fetch'))).toBe(false)
    expect(signOutWasRefused({ status: 0, message: 'Failed to fetch' })).toBe(false)
  })

  it('keeps blocking on anything it cannot place', () => {
    // Not a network error and not an answer: our own bug, or the auth client's.
    // Letting those through would widen the exception past its evidence.
    expect(signOutWasRefused(new Error('Network error'))).toBe(true)
    expect(signOutWasRefused({ message: 'Something went wrong' })).toBe(true)
    expect(signOutWasRefused(undefined)).toBe(true)
    expect(signOutWasRefused(null)).toBe(true)
  })
})

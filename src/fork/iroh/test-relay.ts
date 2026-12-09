/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { afterEach, beforeEach } from 'bun:test'

/**
 * Stand in for a deployment that declares an iroh relay.
 *
 * ⚠ Dialling now refuses outright when nothing declares a relay — that refusal
 * is what keeps a relay-less install off the public n0 servers, and it is the
 * point of the change. The cost is that every suite exercising a peer-to-peer
 * path has to say which kind of deployment it is standing in for, because the
 * honest default is "iroh is off".
 *
 * Seeding `DEV` beside the address is not a loophole: the build-time variable
 * counts only while developing (a declared address is pinned to the backend's
 * own host, which a test has no backend for), so "a development build with a
 * relay baked in" is the real, supported shape this reproduces.
 *
 * Call at module scope, before the suite's own `describe` blocks. Tests that
 * assert the refusal itself delete the variable in their own body and keep
 * working — this only decides what the ambient deployment looks like.
 *
 * @param url Relay address the suite should see declared.
 */
export const seedDeclaredRelay = (url = 'wss://relay.test'): void => {
  beforeEach(() => {
    ;(import.meta.env as Record<string, string | boolean | undefined>).DEV = true
    ;(import.meta.env as Record<string, string | undefined>).VITE_IROH_RELAY_URL = url
  })

  afterEach(() => {
    delete (import.meta.env as Record<string, string | boolean | undefined>).DEV
    delete (import.meta.env as Record<string, string | undefined>).VITE_IROH_RELAY_URL
  })
}

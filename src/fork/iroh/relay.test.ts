/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { resolveRelayUrl } from './relay'

const backend = 'https://backend.volt.example.ru/v1'

describe('resolveRelayUrl', () => {
  it('takes the address the server declared', () => {
    expect(resolveRelayUrl({ declared: 'wss://backend.volt.example.ru/relay', backendUrl: backend })).toBe(
      'wss://backend.volt.example.ru/relay',
    )
  })

  /*
   * ⚠⚠ Nothing declared means iroh is OFF, not "fall back to the public n0
   * relays". That default is the hole this exists to close: inside a closed
   * perimeter the old behaviour reached out to the open internet silently, and
   * a silent reach-out looks like slowness rather than like misconfiguration.
   */
  it('is off when the server declared nothing', () => {
    expect(resolveRelayUrl({ declared: undefined, backendUrl: backend })).toBeUndefined()
    expect(resolveRelayUrl({ declared: '   ', backendUrl: backend })).toBeUndefined()
  })

  /*
   * ⚠ The build-time variable survives only for development. Honouring it in a
   * shipped build would let a value baked at compile time re-enable iroh behind
   * the operator's back, which is exactly what "not declared means off" forbids.
   */
  it('uses the build-time value only while developing', () => {
    expect(resolveRelayUrl({ declared: undefined, buildTime: 'wss://dev.local/relay', isDev: true, backendUrl: backend })).toBe(
      'wss://dev.local/relay',
    )
    expect(
      resolveRelayUrl({ declared: undefined, buildTime: 'wss://dev.local/relay', isDev: false, backendUrl: backend }),
    ).toBeUndefined()
  })

  /** A declared address always wins; the build-time one is a fallback, not an override. */
  it('prefers the declared address over the build-time one', () => {
    expect(
      resolveRelayUrl({
        declared: 'wss://backend.volt.example.ru/relay',
        buildTime: 'wss://dev.local/relay',
        isDev: true,
        backendUrl: backend,
      }),
    ).toBe('wss://backend.volt.example.ru/relay')
  })

  /*
   * ⚠⚠ The relay carries our traffic, so a declared address is a place the app
   * will open a socket to. Pinning it to the backend's own host and port keeps
   * that from becoming a new trust boundary: a compromised or mistyped config
   * cannot point the client at somebody else's machine.
   */
  it('refuses an address on a different host or port than the backend', () => {
    expect(resolveRelayUrl({ declared: 'wss://elsewhere.example.com/relay', backendUrl: backend })).toBeUndefined()
    expect(resolveRelayUrl({ declared: 'wss://backend.volt.example.ru:8443/relay', backendUrl: backend })).toBeUndefined()
  })

  /** Cleartext would hand the relay hop to anyone on the path. */
  it('refuses cleartext', () => {
    expect(resolveRelayUrl({ declared: 'ws://backend.volt.example.ru/relay', backendUrl: backend })).toBeUndefined()
    expect(resolveRelayUrl({ declared: 'http://backend.volt.example.ru/relay', backendUrl: backend })).toBeUndefined()
  })

  it('accepts https as well as wss, since the relay speaks both', () => {
    expect(resolveRelayUrl({ declared: 'https://backend.volt.example.ru/relay', backendUrl: backend })).toBe(
      'https://backend.volt.example.ru/relay',
    )
  })

  it('refuses something that is not an address at all', () => {
    expect(resolveRelayUrl({ declared: 'not a url', backendUrl: backend })).toBeUndefined()
  })

  /*
   * In local mode there is no backend to compare against. Nothing can be
   * declared either, so iroh is simply off — the comparison must not throw.
   */
  it('stays off, without throwing, when there is no backend at all', () => {
    expect(resolveRelayUrl({ declared: 'wss://anything/relay', backendUrl: '' })).toBeUndefined()
  })
})

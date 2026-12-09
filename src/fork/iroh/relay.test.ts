/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { dialsBareNodeId, resolveRelayUrl } from './relay'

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
  it('uses the build-time value while developing', () => {
    expect(
      resolveRelayUrl({ declared: undefined, buildTime: 'wss://dev.local/relay', isDev: true, backendUrl: backend }),
    ).toBe('wss://dev.local/relay')
  })

  /*
   * ⚠ A server build's deployment is the authority: it answers through
   * `/config`, and "it said nothing" is an answer. A value baked at compile time
   * must not re-enable iroh behind that deployment's back.
   */
  it('ignores the build-time value when a backend had its chance to speak', () => {
    expect(
      resolveRelayUrl({ declared: undefined, buildTime: 'wss://dev.local/relay', isDev: false, backendUrl: backend }),
    ).toBeUndefined()
  })

  /*
   * ⚠⚠ Local mode has no `/config` at all, so nothing can ever be declared —
   * which is how a released autonomous build ended up with iroh off
   * unconditionally, unfixable by any setting. The baked value IS the
   * declaration there, exactly as the backend address already is.
   */
  it('takes the baked value as the declaration when there is no backend', () => {
    expect(
      resolveRelayUrl({ declared: undefined, buildTime: 'wss://relay.pilot.local', isDev: false, backendUrl: '' }),
    ).toBe('wss://relay.pilot.local')
    expect(resolveRelayUrl({ declared: undefined, buildTime: '  ', isDev: false, backendUrl: '' })).toBeUndefined()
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
    expect(
      resolveRelayUrl({ declared: 'wss://backend.volt.example.ru:8443/relay', backendUrl: backend }),
    ).toBeUndefined()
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
   * A declared address still has nothing to be pinned against when there is no
   * backend, and an unpinned one from an untrusted channel is what pinning
   * exists to prevent. The comparison must refuse rather than throw.
   */
  it('refuses a declared address when there is no backend to pin it to', () => {
    expect(resolveRelayUrl({ declared: 'wss://anything/relay', backendUrl: '' })).toBeUndefined()
  })

  /*
   * ⚠⚠ The public network, named rather than addressed. `n0` is the one value
   * that turns the n0 directory back on — publishing this node to
   * `dns.iroh.link` every five minutes and resolving bare NodeIds there — which
   * is upstream's out-of-the-box behaviour, now something a deployment asks for
   * by name instead of getting by default.
   *
   * It skips host pinning by construction: a keyword is not an address, so it
   * cannot be made to point at somebody else's machine. Every real URL is still
   * pinned.
   */
  describe('the n0 keyword', () => {
    it('is accepted from a deployment, unpinned, because it names no host', () => {
      expect(resolveRelayUrl({ declared: 'n0', backendUrl: backend })).toBe('n0')
      expect(resolveRelayUrl({ declared: '  n0  ', backendUrl: backend })).toBe('n0')
    })

    it('is accepted baked into an autonomous build', () => {
      expect(resolveRelayUrl({ declared: undefined, buildTime: 'n0', isDev: false, backendUrl: '' })).toBe('n0')
    })

    it('is still ignored when a backend had its chance to speak', () => {
      expect(
        resolveRelayUrl({ declared: undefined, buildTime: 'n0', isDev: false, backendUrl: backend }),
      ).toBeUndefined()
    })

    it('is a whole value, not a prefix — a host that merely starts with it is an address', () => {
      expect(resolveRelayUrl({ declared: 'n0.example.com', backendUrl: backend })).toBeUndefined()
      expect(resolveRelayUrl({ declared: 'N0', backendUrl: backend })).toBeUndefined()
    })
  })
})

/*
 * ⚠⚠ Without the n0 directory a bare NodeId has nowhere to be looked up, so it
 * stops dialling — while a ticket keeps working, because it carries the relay
 * URL inside it. The bridge hands the operator BOTH identifiers
 * (`cli/src/iroh/endpoint.ts:80`), so the one that stopped working has to be
 * refused in words rather than time out.
 */
describe('dialsBareNodeId', () => {
  it('is true only on the public network', () => {
    expect(dialsBareNodeId('n0')).toBe(true)
  })

  it('is false for a self-hosted relay — nothing publishes to a directory there', () => {
    expect(dialsBareNodeId('wss://relay.pilot.local')).toBe(false)
  })

  it('is false when iroh is off, where nothing dials at all', () => {
    expect(dialsBareNodeId(undefined)).toBe(false)
  })
})

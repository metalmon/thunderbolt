/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { bareNodeIdRefusal } from './dialable'

/* 52 lowercase base32 chars is the ed25519 key itself; a ticket is the key plus
   its relay and direct addresses, so it is strictly longer. */
const bareNodeId = 'a'.repeat(52)
const ticket = 'a'.repeat(120)

describe('bareNodeIdRefusal', () => {
  /*
   * ⚠⚠ The bridge prints BOTH identifiers (`cli/src/iroh/endpoint.ts:80`), and
   * only one of them survives a self-hosted relay: a ticket carries the relay
   * URL inside it, while a bare identifier needs n0's directory to become an
   * address. Left alone it does not fail — it hangs until the dial times out,
   * which reads as "the bridge is down" rather than "this one cannot work
   * here". So it is refused in words, at the moment it is typed.
   */
  it('refuses a bare identifier when the deployment runs its own relay', () => {
    expect(bareNodeIdRefusal(bareNodeId, 'wss://relay.pilot.local')).not.toBeNull()
  })

  it('allows a bare identifier on the public network, where the directory exists', () => {
    expect(bareNodeIdRefusal(bareNodeId, 'n0')).toBeNull()
  })

  /** A ticket is self-sufficient — it never needs a directory. */
  it('never refuses a ticket', () => {
    expect(bareNodeIdRefusal(ticket, 'wss://relay.pilot.local')).toBeNull()
    expect(bareNodeIdRefusal(ticket, 'n0')).toBeNull()
  })

  /*
   * ⚠ When iroh is off entirely, "off" is the answer the operator needs — not a
   * lecture about identifier shapes. That refusal belongs to the caller's own
   * gate, which runs first.
   */
  it('stays silent when iroh is off, leaving that refusal to the gate', () => {
    expect(bareNodeIdRefusal(bareNodeId, undefined)).toBeNull()
  })

  it('ignores anything that is not an iroh target at all', () => {
    expect(bareNodeIdRefusal('wss://agent.example.com/acp', 'wss://relay.pilot.local')).toBeNull()
    expect(bareNodeIdRefusal('  ', 'wss://relay.pilot.local')).toBeNull()
  })

  /** Surrounding whitespace is the user's, not a different identifier. */
  it('reads a padded identifier as the identifier it is', () => {
    expect(bareNodeIdRefusal(`  ${bareNodeId}  `, 'wss://relay.pilot.local')).not.toBeNull()
  })
})

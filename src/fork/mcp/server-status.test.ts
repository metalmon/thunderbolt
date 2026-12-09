/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { mcpServerStatus } from './server-status'

/**
 * What the card says, derived from three facts the connection layer already has.
 *
 * ⚠ The whole point is the case this fork shipped broken: a bridge answers
 * `initialize` (so the transport is up) and then says nothing until a human
 * approves. Upstream reads "transport is up" as "connected" and paints the card
 * green with zero tools — the user is told everything is fine while nothing works.
 */
describe('mcpServerStatus', () => {
  const iroh = { type: 'iroh' as const, isConnected: true, dialError: null }

  it('waits rather than claiming success while the tool list is still unanswered', () => {
    expect(mcpServerStatus({ ...iroh, tools: { state: 'pending' } })).toBe('awaiting-approval')
  })

  /* A request that outlived its deadline is not the same as one still in flight:
   * the first is a dead end the user must act on, the second is normal. */
  it('separates a deadline that passed from a request still in flight', () => {
    expect(mcpServerStatus({ ...iroh, tools: { state: 'timed-out' } })).toBe('no-answer')
  })

  /* The bridge never answers with an empty list — it answers with a refusal
   * carrying a human sentence. That sentence is the whole value, so the card
   * must not read "connected". */
  it('does not call a refused tool list a connection', () => {
    expect(mcpServerStatus({ ...iroh, tools: { state: 'failed' } })).toBe('disconnected')
  })

  it('is connected once tools actually arrived', () => {
    expect(mcpServerStatus({ ...iroh, tools: { state: 'ready', count: 7 } })).toBe('connected')
  })

  /*
   * ⚠ An empty list is a REFUSAL dressed as success only for the iroh bridge.
   * An ordinary http server that exposes prompts but no tools is entitled to
   * return zero, and calling that "awaiting approval" would be nonsense — there
   * is nobody to approve anything.
   */
  it('lets a plain http server have no tools without inventing an approval', () => {
    const http = { type: 'http' as const, isConnected: true, dialError: null }
    expect(mcpServerStatus({ ...http, tools: { state: 'ready', count: 0 } })).toBe('connected')
    expect(mcpServerStatus({ ...http, tools: { state: 'pending' } })).toBe('connecting')
  })

  /** A dial that failed outranks anything the tool list has to say. */
  it('keeps a dial failure ahead of the tool list', () => {
    expect(mcpServerStatus({ ...iroh, isConnected: false, dialError: new Error('refused'), tools: { state: 'pending' } })).toBe(
      'disconnected',
    )
  })

  it('is still connecting before the transport is up', () => {
    expect(mcpServerStatus({ ...iroh, isConnected: false, tools: { state: 'pending' } })).toBe('connecting')
  })
})

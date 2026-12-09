/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { toolsOutcomeOf, toolsQueryOptions } from './tools-query'

describe('toolsQueryOptions', () => {
  /*
   * ⚠ One key per server, not one key for the set. Upstream keys on every
   * connected server at once, so connecting a second server re-fetches the
   * first and blanks both cards — and no card can tell its own state from its
   * neighbour's.
   */
  it('keys on the server, so one card does not disturb another', () => {
    expect(toolsQueryOptions('a', 1, async () => ({})).queryKey).toEqual(['mcp-server-tools', 'a', 1])
    expect(toolsQueryOptions('b', 1, async () => ({})).queryKey).toEqual(['mcp-server-tools', 'b', 1])
  })

  /** A reconnect swaps the client; serving the dead one's tools would be wrong. */
  it('treats a replaced client as a different question', () => {
    expect(toolsQueryOptions('a', 1, async () => ({})).queryKey).not.toEqual(toolsQueryOptions('a', 2, async () => ({})).queryKey)
  })

  /*
   * ⚠⚠ The shared query client retries three times by default. With a six
   * minute deadline that turns "nobody answered" into twenty minutes of
   * silence, which is indistinguishable from the bug being fixed here.
   */
  it('does not retry a deadline three times over', () => {
    expect(toolsQueryOptions('a', 1, async () => ({})).retry).toBe(false)
  })

  it('returns the tool names', async () => {
    await expect(toolsQueryOptions('a', 1, async () => ({ read: {}, write: {} })).queryFn()).resolves.toEqual(['read', 'write'])
  })
})

describe('toolsOutcomeOf', () => {
  it('reports a request still in flight as pending', () => {
    expect(toolsOutcomeOf({ isPending: true, error: null })).toEqual({ state: 'pending' })
  })

  /*
   * ⚠ Our deadline and the server's refusal must not collapse into one state.
   * "Nobody answered" asks the operator to retry; a refusal carries a sentence
   * written for a human, and showing "timed out" instead would throw it away.
   */
  it('separates our own deadline from the server refusing', () => {
    expect(toolsOutcomeOf({ isPending: false, error: new Error('Tool list deadline of 360000ms passed with no answer') })).toEqual(
      { state: 'timed-out' },
    )
    expect(toolsOutcomeOf({ isPending: false, error: new Error('мост 1c-connect: mcp-1c не запускается') })).toEqual({
      state: 'failed',
    })
  })

  it('counts what actually arrived', () => {
    expect(toolsOutcomeOf({ isPending: false, error: null, data: ['read', 'write'] })).toEqual({ state: 'ready', count: 2 })
  })

  /** A server with prompts but no tools answered honestly; that is not pending. */
  it('treats an honest empty answer as an answer', () => {
    expect(toolsOutcomeOf({ isPending: false, error: null, data: [] })).toEqual({ state: 'ready', count: 0 })
  })
})

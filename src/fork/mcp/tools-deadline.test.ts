/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { getClock } from '@/testing-library'
import { toolsWithDeadline, toolsDeadlineMs } from './tools-deadline'

/*
 * ⚠ The deadline is driven by the suite's fake clock, never by a real timer.
 * A lone `setTimeout` inside a test does not fire at all under Bun on Windows —
 * the run simply hangs — and `--timeout` does not rescue it. Recorded defect;
 * the rest of this suite drives time the same way.
 */
const expire = async (pending: Promise<unknown>): Promise<unknown> => {
  // The handler goes on FIRST: advancing the clock settles the promise, and a
  // rejection with nothing attached is an unhandled rejection, not a failure.
  const settled = pending.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  await getClock().runAllAsync()
  const outcome = await settled
  if (!outcome.ok) throw outcome.error
  return outcome.value
}

/**
 * A deadline the MCP library does not provide and cannot be asked for.
 *
 * ⚠ Measured, not assumed: `@ai-sdk/mcp@1.0.42` sets no timer anywhere in
 * `request()`, its `timeout` field is declared in the type and ignored by the
 * implementation, and `signal` has no `abort` listener. A server that never
 * answers leaves the promise pending forever — which is exactly how a live
 * connection with zero tools came to look like success.
 */
describe('toolsWithDeadline', () => {
  const never = () => new Promise<Record<string, unknown>>(() => {})

  it('gives up on a server that never answers', async () => {
    await expect(expire(toolsWithDeadline(never, 5))).rejects.toThrow(/deadline/i)
  })

  it('passes a real answer straight through', async () => {
    await expect(toolsWithDeadline(async () => ({ a: {}, b: {} }), 5_000)).resolves.toEqual({ a: {}, b: {} })
  })

  it('keeps the failure the server sent instead of replacing it with a deadline', async () => {
    const refusal = new Error('мост 1c-connect: mcp-1c не запускается')
    await expect(toolsWithDeadline(async () => Promise.reject(refusal), 5_000)).rejects.toThrow(refusal.message)
  })

  /*
   * ⚠⚠ The load-bearing one. Giving up MUST NOT close the client: the bridge
   * holds our request until a human approves, and approval can come after we
   * stopped waiting — at which point the real answer still arrives and the user
   * presses Refresh. Closing here would turn "approved late" into a dead card,
   * and re-dialling is forbidden (the connection survives approval).
   */
  it('leaves the connection alone when it gives up', async () => {
    let closed = false
    const client = { tools: never, close: () => void (closed = true) }
    await expire(toolsWithDeadline(() => client.tools(), 5)).catch(() => {})
    expect(closed).toBe(false)
  })
})

describe('toolsDeadlineMs', () => {
  /*
   * ⚠ Measured against the bridge's own constants, not guessed: its approval
   * request lives 5 minutes (`enroll::DECISION`). Ours must outlast that so the
   * bridge always refuses FIRST and refuses in words — a human sentence beats
   * our silent "timed out". The floor matters too: a cold `mcp-1c` start eats
   * about 40 seconds, and cutting that off would kill a legitimate wait.
   */
  it('outlasts the time a person is given to decide', () => {
    expect(toolsDeadlineMs).toBeGreaterThan(5 * 60_000)
    expect(toolsDeadlineMs).toBeLessThan(15 * 60_000)
  })
})

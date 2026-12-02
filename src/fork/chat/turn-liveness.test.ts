/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { hasOpenToolCall } from './turn-liveness'

const answering = (...parts: { type: string; state?: string; text?: string }[]) => [
  { role: 'user', parts: [{ type: 'text', text: 'go' }] },
  { role: 'assistant', parts },
]

describe('hasOpenToolCall', () => {
  /*
   * The case this exists for: `delegate` arrives as an ACP tool call and stays
   * open while synchronous delegates run, producing nothing. Measuring the
   * turn's duration instead killed it at two minutes, and the agent logged the
   * client as having interrupted.
   */
  it('counts a tool call that has been made and has no result yet', () => {
    expect(hasOpenToolCall(answering({ type: 'dynamic-tool', state: 'input-available' }))).toBe(true)
    expect(hasOpenToolCall(answering({ type: 'tool-delegate', state: 'input-streaming' }))).toBe(true)
  })

  it('does not count one that finished, either way', () => {
    expect(hasOpenToolCall(answering({ type: 'dynamic-tool', state: 'output-available' }))).toBe(false)
    expect(hasOpenToolCall(answering({ type: 'dynamic-tool', state: 'output-error' }))).toBe(false)
  })

  /* A turn that stopped mid-answer with nothing open is what the watchdog is for. */
  it('does not count a half-written answer', () => {
    expect(hasOpenToolCall(answering({ type: 'text', text: 'half an answ' }))).toBe(false)
  })

  it('ignores anything that is not the assistant answering', () => {
    expect(hasOpenToolCall([{ role: 'user', parts: [{ type: 'text', text: 'go' }] }])).toBe(false)
    expect(hasOpenToolCall([])).toBe(false)
  })
})

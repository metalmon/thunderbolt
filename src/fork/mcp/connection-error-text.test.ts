/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'
import { irohDisabledReason } from '@/acp/iroh/iroh-transport'
import { connectionErrorText } from './connection-error-text'

describe('connectionErrorText', () => {
  /*
   * ⚠⚠ The whole reason this exists. Promoting the server's own sentence to the
   * visible line promoted OUR internal ones with it: thrown Errors stay English
   * by project rule, and one of them was reaching the card verbatim —
   * «Peer-to-peer connections are turned off: this deployment declares no iroh
   * relay.» in the middle of a Russian panel.
   */
  /* ⚠ Asserted on CONTENT, not on the returned type: `src/testing-library.ts`
     mocks the lingui macros with identity implementations, so a descriptor and
     a passed-through string are both strings here. What matters is that our own
     wording is gone and the display copy stands in its place. */
  it('replaces the refusal we wrote ourselves with display copy', () => {
    const text = connectionErrorText(new Error(irohDisabledReason))

    expect(text).not.toBe(irohDisabledReason)
    expect(String(text)).toContain('administrator')
  })

  /** Our own deadline is ours too — and it carries a number no reader needs. */
  it('replaces our own tool-list deadline, millisecond count and all', () => {
    const text = connectionErrorText(new Error('Tool list deadline of 360000ms passed with no answer'))

    expect(String(text)).not.toContain('360000')
    expect(String(text)).toContain('did not answer in time')
  })

  /*
   * ⚠ And the opposite, which must not regress: a bridge refuses in words
   * written for a person, and that sentence is the whole value of the exchange.
   * It is shown exactly as sent — never matched, never rewritten.
   */
  it("leaves the peer's own sentence alone", () => {
    const refusal = 'База 1С не опубликована — опубликуйте её и повторите'
    expect(connectionErrorText(new Error(refusal))).toBe(refusal)
  })

  it('says nothing when there is no error', () => {
    expect(connectionErrorText(null)).toBeNull()
  })

  /** An Error with no message is not a sentence; the generic line covers it. */
  it('says nothing for an empty message', () => {
    expect(connectionErrorText(new Error(''))).toBeNull()
  })
})

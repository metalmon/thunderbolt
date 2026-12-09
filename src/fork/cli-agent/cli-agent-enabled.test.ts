/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { afterEach, describe, expect, it } from 'bun:test'
import { isCliAgentEnabled } from './cli-agent-enabled'

const env = import.meta.env as Record<string, string | undefined>

describe('isCliAgentEnabled', () => {
  afterEach(() => {
    delete env.VITE_CLI_AGENT_ENABLED
  })

  /*
   * ⚠ Opt-out, exactly like the updater switch beside it: an unset variable has
   * to keep the row visible, so an ordinary build — and upstream's own — is
   * unaffected by a deployment that never heard of this flag.
   */
  it('keeps the row for a build that says nothing', () => {
    delete env.VITE_CLI_AGENT_ENABLED
    expect(isCliAgentEnabled()).toBe(true)
  })

  it('hides the row only for the exact opt-out', () => {
    env.VITE_CLI_AGENT_ENABLED = 'false'
    expect(isCliAgentEnabled()).toBe(false)
  })

  /*
   * ⚠ A near miss must not disable anything. `'False'`, `'0'` and `''` are how a
   * shell or a CI form mangles the value, and reading any of them as "off" would
   * turn a typo into a silently missing feature.
   */
  it('treats anything else as on, typos included', () => {
    for (const value of ['true', 'True', 'False', '0', '', 'no']) {
      env.VITE_CLI_AGENT_ENABLED = value
      expect(isCliAgentEnabled()).toBe(true)
    }
  })
})

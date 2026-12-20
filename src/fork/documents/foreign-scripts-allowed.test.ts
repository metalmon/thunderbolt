/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'

import { foreignScriptsAllowed } from './foreign-scripts-allowed'

describe('foreignScriptsAllowed', () => {
  it('refuses on Linux, whose engine cannot attribute IPC to a frame', () => {
    expect(foreignScriptsAllowed(() => 'linux')).toBe(false)
  })

  it('allows everywhere else', () => {
    for (const platform of ['windows', 'macos', 'web', 'ios', 'android'] as const) {
      expect(foreignScriptsAllowed(() => platform)).toBe(true)
    }
  })
})

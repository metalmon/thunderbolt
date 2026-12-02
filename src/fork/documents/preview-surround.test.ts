/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { previewSurroundStyle } from './preview-surround'

describe('previewSurroundStyle', () => {
  /*
   * The whole point: a SOLID colour from the host theme. Transparency was tried and
   * is not wanted — the surround is a surface of ours, so it is painted as one.
   */
  it('paints a solid colour, never a transparent body', () => {
    const style = previewSurroundStyle('oklch(0.27 0 0)', 'dark')

    expect(style).toContain('background: oklch(0.27 0 0)')
    expect(style).not.toContain('transparent')
  })

  it('carries the colour scheme so the frame scrollbar matches', () => {
    expect(previewSurroundStyle('#eee', 'dark')).toContain('color-scheme: dark')
    expect(previewSurroundStyle('#eee', 'light')).toContain('color-scheme: light')
    expect(previewSurroundStyle('#eee', 'paper')).toContain('color-scheme: light')
  })

  /* Nothing to say is better than `background: ;`, which would make the frame white. */
  it('says nothing when the token could not be resolved', () => {
    expect(previewSurroundStyle('', 'light')).toBe('')
  })
})

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { panelNeedsResize, readPanelWidth } from './panel-reconcile'

describe('panelNeedsResize', () => {
  it('drives the width on every transition, as upstream does', () => {
    expect(panelNeedsResize(true, 0, true, false)).toBe(true)
    expect(panelNeedsResize(false, 50, true, false)).toBe(true)
    expect(panelNeedsResize(true, 50, false, true)).toBe(true)
  })

  it('leaves a settled panel alone', () => {
    expect(panelNeedsResize(true, 50, false, false)).toBe(false)
    expect(panelNeedsResize(false, 0, false, false)).toBe(false)
  })

  // The reported bug: the collapse ran while the panel was unmounted inside a
  // Mini App, so a closed view came back to a chat holding half the window.
  it('collapses a panel left wide by a closed view', () => {
    expect(panelNeedsResize(false, 50, false, false)).toBe(true)
  })

  it('opens a panel that mounted at zero while the view is open', () => {
    expect(panelNeedsResize(true, 0, false, false)).toBe(true)
  })
})

describe('readPanelWidth', () => {
  it('answers the width the group reports', () => {
    expect(readPanelWidth({ getSize: () => ({ asPercentage: 42 }) })).toBe(42)
  })

  // The panel is mounted and its ref is set before the group registers it, and
  // `getSize()` throws there. Reading it optimistically ended the render in the
  // app's error screen: "Layout not found for Panel content-view".
  it('answers null while the group has no layout for the panel', () => {
    expect(
      readPanelWidth({
        getSize: () => {
          throw new Error('Layout not found for Panel content-view')
        },
      }),
    ).toBeNull()
  })
})

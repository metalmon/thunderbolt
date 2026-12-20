/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'

import { foreignFrameProps } from './local-html-viewer'

// The security decision of this viewer, asserted on the props themselves rather than
// inferred from a render — a rendered frame would need the sandbox host mocked, and a
// process-wide module mock has broken sibling test files in this repo before.
describe('foreignFrameProps', () => {
  it('never asks for the harness, so the bridge is absent from the frame', () => {
    expect(foreignFrameProps('<p>x</p>', true).harness).toBe(false)
  })

  it('renders as a page: scripts stay on where the engine can attribute IPC', () => {
    expect(foreignFrameProps('<p>x</p>', true).allowScripts).toBe(true)
  })

  it('drops the scripts where it cannot', () => {
    expect(foreignFrameProps('<p>x</p>', false).allowScripts).toBe(false)
  })

  it('still shows the document when its scripts are refused', () => {
    expect(foreignFrameProps('<html><body><p>видно</p></body></html>', false).html).toContain('видно')
  })

  it('strips self-navigation on the way in', () => {
    const html = foreignFrameProps(
      '<html><head><meta http-equiv="refresh" content="0;url=https://evil.test"></head><body>x</body></html>',
      true,
    ).html
    expect(html).not.toContain('evil.test')
  })

  it('leaves the scripts the page carries in place', () => {
    expect(foreignFrameProps('<html><body><script>window.x=1</script></body></html>', true).html).toContain('window.x=1')
  })
})

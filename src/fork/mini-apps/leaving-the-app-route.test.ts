/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import { routeHostsContentView } from '@/layout/content-view-host'
import { leavingHostClosesView } from './leaving-the-app-route'

/** The route pair a navigation is, as the layout reads it. */
const leaving = (from: string, to: string, isOpen: boolean) =>
  leavingHostClosesView(routeHostsContentView(from), routeHostsContentView(to), isOpen)

describe('leavingHostClosesView', () => {
  it('closes the view when the Mini App is left with one open', () => {
    // The report: open a step or a page in the panel's chat, then start a new chat —
    // `main-layout` opened its aside for it and the chat kept the narrow column.
    expect(leaving('/apps/docs', '/chats/new', true)).toBeTrue()
  })

  it('leaves a view opened on an ordinary route alone', () => {
    // Between chats the aside is the user's own: upstream keeps it, and so do we.
    expect(leaving('/chats/a', '/chats/b', true)).toBeFalse()
  })

  it('does nothing when the panel is left with no view open', () => {
    expect(leaving('/apps/docs', '/chats/new', false)).toBeFalse()
  })

  it('does nothing while still inside the Mini App', () => {
    // Switching documents or chats within the panel keeps what the panel is showing.
    expect(leaving('/apps/docs', '/apps/docs?chat=abc', true)).toBeFalse()
  })
})

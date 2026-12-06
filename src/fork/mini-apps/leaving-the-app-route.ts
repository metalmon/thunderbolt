/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { useEffect, useRef } from 'react'

/**
 * Whether leaving a route that hosts the content view itself must close that view.
 *
 * The open/closed state is one context for every route, and `/apps/` draws the view
 * inside its own pane instead of `main-layout`'s aside (`routeHostsContentView`).
 * Upstream reads that as a feature — "a view opened on one route follows the user to the
 * next" — and inside the Mini App that view is a step, a chip or a `ui://` canvas the
 * panel's own chat opened. Carry it out of the panel and `main-layout` opens ITS aside
 * for it: a brand-new chat loses a third of its width to a panel about a document the
 * new chat has nothing to do with. Reported as "the width does not come back".
 *
 * So the view belongs to the surface it was opened on: leaving that surface closes it.
 * Coming back opens nothing on its own, which is the same as any other route.
 */
export const leavingHostClosesView = (
  /** Did the route the user came FROM host the view itself? */
  wasHosted: boolean,
  /** Does the route they are on now? */
  isHosted: boolean,
  /** Is a view open at all? */
  isOpen: boolean,
): boolean => wasHosted && !isHosted && isOpen

/**
 * Close the content view when the user leaves the route that hosted it.
 *
 * The seam `main-layout` calls: one hook, the decision above, no other behaviour.
 */
export const useCloseViewLeavingHost = (isHosted: boolean, isOpen: boolean, close: () => void): void => {
  const wasHosted = useRef(isHosted)
  useEffect(() => {
    if (leavingHostClosesView(wasHosted.current, isHosted, isOpen)) {
      close()
    }
    wasHosted.current = isHosted
  }, [isHosted, isOpen, close])
}

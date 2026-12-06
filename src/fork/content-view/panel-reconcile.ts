/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). New file — do not upstream. */

/**
 * Whether the content-view panel's width still has to be driven to its target.
 *
 * Upstream drives the width on a TRANSITION only: the panel animates when the
 * view opens, closes, or swaps type, and nothing looks at it again. That holds
 * while the panel is on screen for every one of those moments — and it is not,
 * because `/apps/` hosts the view inside the route and `main-layout` stops
 * rendering the aside there. Close the view inside a Mini App and the transition
 * runs against an unmounted panel; the next chat route mounts it at the width
 * the panel group still remembers, with the view closed and `isOpen` unchanged,
 * so no further transition is ever scheduled. The result is half a window of
 * empty space beside the chat, with no handle and nothing in it — reported as
 * "the width does not come back" and reproduced with `content-view` at 1000px
 * of 2048 while the view was closed.
 *
 * So the width is reconciled, not merely transitioned: a size that contradicts
 * the open state is reason enough to animate, whatever the transition did.
 */
export const panelNeedsResize = (
  /** Is a view open and hosted by this panel? */
  isOpen: boolean,
  /** The panel's current width, as a percentage of the group. */
  currentWidth: number,
  /** Did the open state change since the last run? */
  openChanged: boolean,
  /** Did the view type change while staying open (a document replaced by an artifact)? */
  typeChangedWhileOpen: boolean,
): boolean => openChanged || typeChangedWhileOpen || (isOpen ? currentWidth === 0 : currentWidth > 0)

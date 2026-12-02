/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { useResolvedAppearance, type ResolvedAppearance } from '@/fork/theme/resolved-appearance'

/** The host token the surround takes its colour from — the app's own muted surface,
 *  the same one every other inset panel uses. */
const surroundToken = '--color-muted'

/**
 * The style that colours the area around a previewed document's pages.
 *
 * The pages are drawn in a `sandbox=""` frame built from a `srcDoc`, so nothing of
 * the app's stylesheet reaches inside it and the frame's own CSS carries a literal
 * `background: gray` — the mid grey Word and Acrobat use on their light chrome,
 * which against this app's near-black reads as a glaring slab.
 *
 * ⚠ The answer is NOT a transparent body. A transparent frame has cost this fork
 * time before, and it buys nothing here: the surround is a surface of ours, so it
 * is painted as one — a SOLID colour, resolved from the host's theme and handed
 * over with the document.
 *
 * Appended after the snapshot's own head style, so it wins on cascade order at
 * equal specificity and the upstream grey stays the fallback if this is ever
 * absent. `color-scheme` comes along so the frame's scrollbar matches too.
 */
export const previewSurroundStyle = (color: string, appearance: ResolvedAppearance): string =>
  color
    ? `<style>:root { color-scheme: ${appearance === 'dark' ? 'dark' : 'light'}; } body { background: ${color}; }</style>`
    : ''

/** Read the surround colour off the host document. The one DOM-touching line, kept
 *  apart from the string building so that stays pure. */
const readSurroundColor = (): string =>
  getComputedStyle(document.documentElement).getPropertyValue(surroundToken).trim()

/**
 * The surround style for the theme in force now. A hook rather than a constant so a
 * theme change re-renders the frame with the new colour instead of leaving the last
 * one baked into the `srcDoc`.
 */
export const usePreviewSurroundStyle = (): string => previewSurroundStyle(readSurroundColor(), useResolvedAppearance())

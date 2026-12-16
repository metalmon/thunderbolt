/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * The palette must hold the interface together on its own.
 *
 * Agreed with the owner as the acceptance criterion for the perimeter's screens:
 * **the interface stays legible with every shadow switched off.** Elevation here is
 * 3–6% opacity, which survives a designer's monitor and not a workshop's — an
 * uncalibrated panel at full brightness, daylight on the glass, often a KVM hop. So
 * separation has to come from lightness and borders, and this pins both.
 *
 * Read straight out of `src/index.css`, because a token the stylesheet does not
 * actually carry proves nothing.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf-8')

/** Everything up to `.dark` is the light theme; the `.dark` block follows. */
const darkAt = css.indexOf('.dark {')
const scopes = { light: css.slice(0, darkAt), dark: css.slice(darkAt) }

/** Reads one `--color-*` hex token out of a scope. Non-hex tokens are not asserted here. */
const token = (scope: keyof typeof scopes, name: string): string => {
  const found = scopes[scope].match(new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})`))
  if (!found) throw new Error(`--color-${name} is not a hex token in the ${scope} theme`)
  return found[1]
}

const channel = (value: number): number => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((at) => channel(parseInt(hex.slice(at, at + 2), 16) / 255))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.1 contrast ratio, rounded the way the spec's thresholds are read. */
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100
}

const ratio = (scope: keyof typeof scopes, fg: string, bg: string): number =>
  contrast(token(scope, fg), token(scope, bg))

/** Every surface a person sees behind content, and the layers it must not merge with. */
const surfaces = ['card', 'sidebar', 'muted', 'accent'] as const

describe.each(['light', 'dark'] as const)('%s theme holds up with shadows off', (scope) => {
  it.each(surfaces)('separates %s from the page background', (surface) => {
    // 1.12:1 is a real step, not the 1.03-1.10 the surfaces used to share — at which
    // the card, the sidebar and the hover state were one flat field. The floor is not
    // higher because near-white surfaces cannot be 1.25:1 apart without dragging the
    // page into a visibly brown tone, which changes the look rather than fixing the
    // structure. The border below carries the rest of the weight.
    expect(ratio(scope, surface, 'background')).toBeGreaterThanOrEqual(1.12)
  })

  it.each(['background', 'card', 'sidebar', 'muted', 'accent'] as const)(
    'keeps muted text readable on %s',
    (surface) => {
      // The whole second layer of text is set in this one colour: section labels,
      // descriptions, empty states, the model name. AA for body text, everywhere.
      expect(ratio(scope, 'muted-foreground', surface)).toBeGreaterThanOrEqual(4.5)
    },
  )

  it.each(['background', 'card'] as const)('gives a structural border an edge on %s', (surface) => {
    // WCAG 1.4.11: a non-text element that carries meaning needs 3:1. An input's
    // contour is the element that says where the field ends and the page begins.
    expect(ratio(scope, 'border-strong', surface)).toBeGreaterThanOrEqual(3)
  })

  it('gives an input a contour of its own', () => {
    expect(ratio(scope, 'input', 'card')).toBeGreaterThanOrEqual(3)
  })

  it.each(['background', 'card', 'sidebar', 'muted', 'accent'] as const)(
    'keeps destructive text readable on %s',
    (surface) => {
      // Red TEXT, not the red button: error messages, composer alerts, the app
      // error screen, the fingerprint warning on device approval — 91 files reach
      // for `text-destructive`. It is the copy a person needs most and the light
      // theme had it at 2.42:1, which is why this floor exists at all. The button
      // is the separate pair below.
      expect(ratio(scope, 'destructive', surface)).toBeGreaterThanOrEqual(4.5)
    },
  )

  it('keeps the destructive button legible', () => {
    expect(ratio(scope, 'destructive-foreground', 'destructive')).toBeGreaterThanOrEqual(4.5)
  })

  it.each(['background', 'card', 'sidebar'] as const)('makes the focus ring visible on %s', (surface) => {
    // WCAG 1.4.11 again: the focus indicator is how a person navigating by keyboard
    // knows where they are. ⚠ The ring must be used at FULL strength — the global
    // rule in index.css once drew it at 50% alpha, which halved a 9.87:1 token to
    // 2.80:1 on screen and made the floor meaningless.
    expect(ratio(scope, 'ring', surface)).toBeGreaterThanOrEqual(3)
  })
})

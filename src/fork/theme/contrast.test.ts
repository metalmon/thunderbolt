/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * The palette must hold the interface together on its own.
 *
 * The screens must stay legible with every shadow switched off. Elevation here is
 * 3–6% opacity, which survives a designer's monitor and not a workshop's — an
 * uncalibrated panel at full brightness, daylight on the glass, often a KVM hop. So
 * separation has to come from lightness and borders.
 *
 * ⚠ What this file asserts is WCAG, not taste. An earlier revision also pinned a
 * 1.12:1 floor between adjacent surfaces and described it as a criterion agreed
 * with the owner. It was not: the number was invented while working, and the owner
 * said so plainly when asked. It is gone. The light theme now sits on the okta-ui
 * house values, where surfaces are ~1.05 apart and the 1px line carries the rest —
 * and above a #f5f2ee page a 1.12 step is unreachable anyway, since even pure white
 * clears it by only 1.116 and pure white is banned here.
 *
 * Read straight out of `src/index.css`, because a token the stylesheet does not
 * actually carry proves nothing.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf-8')

/**
 * Three themes live in this one file, so it is cut three ways.
 *
 * ⚠ This used to be a single cut at `.dark {`, which put `.paper` — declared
 * further down — inside the dark slice. `token()` takes the FIRST match, so every
 * dark assertion happened to read the dark value and nobody noticed; the day a
 * token left `.dark`, the regex would have silently read `.paper`'s value and the
 * gate would have gone green on the wrong number. `.paper` itself was asserted by
 * nothing at all.
 */
const darkAt = css.indexOf('.dark {')
const paperAt = css.indexOf('.paper {')
if (darkAt < 0 || paperAt < 0 || paperAt < darkAt) {
  throw new Error('index.css must declare .dark and then .paper; the slices below depend on that order')
}
const scopes = {
  light: css.slice(0, darkAt),
  dark: css.slice(darkAt, paperAt),
  paper: css.slice(paperAt),
}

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

/**
 * Every `--color-*` the dark theme declares must also be declared by paper.
 *
 * Eight were missing when paper was last written — `--color-panel`, the two muted
 * brand stops and all five chart colours — so paper silently inherited the light
 * theme's values for them. That is how it ended up with a raspberry switch beside a
 * terracotta button on one screen.
 */
it('paper declares every token the dark theme declares', () => {
  const declared = (scope: keyof typeof scopes): string[] =>
    [...scopes[scope].matchAll(/--color-([a-z0-9-]+):/g)].map((found) => found[1])
  const missing = declared('dark').filter((name) => !declared('paper').includes(name))
  expect(missing).toEqual([])
})

describe.each(['light', 'dark', 'paper'] as const)('%s theme holds up with shadows off', (scope) => {
  it.each(surfaces)('keeps %s from collapsing into the page background', (surface) => {
    // Not a legibility threshold — the house's own measured step (~1.05 in its light
    // half). It only catches a surface being set to the page colour outright, which
    // would leave the layer existing on a shadow alone. Real separation is the job of
    // --color-border and --color-border-strong, asserted below.
    expect(ratio(scope, surface, 'background')).toBeGreaterThanOrEqual(1.03)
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
    // WCAG 1.4.11: a non-text element that carries meaning needs 3:1. This token is
    // the RESTING border of the checkbox and the onboarding radio — the whole of an
    // unchecked box is its outline — and the focus border of Input, Textarea, Select
    // and Combobox.
    //
    // ⚠ It is NOT what Input draws at rest: that is `border-border`, at 1.08:1, and
    // the owner's decision is that it stays that way. An earlier revision of this
    // comment claimed the opposite ("an input's contour is the element that says
    // where the field ends"), which made the gate look like it was guarding
    // something it never touched.
    expect(ratio(scope, 'border-strong', surface)).toBeGreaterThanOrEqual(3)
  })

  it('keeps the --color-input element readable against a card', () => {
    // What this token actually paints in the light and paper themes: the OFF track
    // of the Switch (switch.tsx), and the border of AutosizeTextarea, the onboarding
    // choice card and the recovery-key entry. All of them are non-text elements that
    // carry meaning, so 3:1 holds for the same WCAG 1.4.11 reason.
    //
    // Only where --color-input IS a contour. The dark theme spends it on a
    // translucent FILL instead (`rgb(255 255 255 / 7%)`, so a field lifts off
    // whatever surface it sits on), and an edge is not what it draws there.
    //
    // ⚠ This skip is what the old single-cut slicing hid: the dark slice ran to the
    // end of the file, so the regex walked past dark's translucent value and matched
    // `.paper`'s hex one. The assertion was green and measuring another theme's
    // token. It is the exact failure the three-way cut above exists to prevent.
    if (!/--color-input:\s*#[0-9a-fA-F]{6}/.test(scopes[scope])) return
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

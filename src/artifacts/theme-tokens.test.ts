/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import { buildThemeStyleTag, resolveArtifactColorScheme } from './theme-tokens'

describe('buildThemeStyleTag', () => {
  it('emits only tokens with a non-empty value', () => {
    const tag = buildThemeStyleTag(
      { '--color-background': 'oklch(1 0 0)', '--color-foreground': '', '--radius': '0.5rem' },
      'light',
    )
    expect(tag).toContain('--color-background: oklch(1 0 0) !important;')
    expect(tag).toContain('--radius: 0.5rem !important;')
    // The DECLARATION must be absent, not the name: the form-control defaults below
    // read `var(--color-foreground)`, which is a use rather than an override.
    expect(tag).not.toContain('--color-foreground:')
  })

  it('marks every emitted declaration !important so an agent :root{} cannot win the cascade', () => {
    const tag = buildThemeStyleTag({ '--color-primary': '#000', '--color-border': '#111' }, 'dark')
    expect(tag).toContain('--color-primary: #000 !important;')
    expect(tag).toContain('--color-border: #111 !important;')
  })

  it('never hands an artifact --color-input', () => {
    // Its meaning inverts between themes — an opaque mid-tone in light, a
    // translucent film in dark — so `background: var(--color-input)` looked right
    // in dark and turned into a dark slab in light. Reported from the field.
    const tag = buildThemeStyleTag({ '--color-input': '#8d8375', '--color-card': '#faf8f5' }, 'light')
    expect(tag).not.toContain('--color-input:')
    expect(tag).toContain('--color-card: #faf8f5 !important;')
  })

  it('gives native fields the app look without the artifact styling them', () => {
    const tag = buildThemeStyleTag({ '--color-card': '#faf8f5' }, 'light')
    expect(tag).toContain('background-color: var(--color-card)')
    expect(tag).toContain('outline: 2px solid var(--color-ring)')
    // Checkboxes and radios are drawn by the platform; padding and a border mangle
    // them, so they are excluded and themed through accent-color instead.
    expect(tag).toContain('input:not([type=checkbox]):not([type=radio])')
    expect(tag).toContain('accent-color: var(--color-brand)')
    // No !important anywhere in the control defaults: this tag is first in <head>,
    // so an artifact's own rules must still win.
    expect(tag.slice(tag.indexOf('input:not('))).not.toContain('!important')
  })

  it('always emits color-scheme, even with no resolved tokens', () => {
    const empty = buildThemeStyleTag({}, 'dark')
    expect(empty).toContain('color-scheme: dark;')
    // The :root block carries color-scheme and accent-color; the form-control
    // defaults and then the fork's reading-font @font-face + themed scrollbar
    // follow it (see canvas-font.ts).
    expect(empty).toContain('<style>:root {  color-scheme: dark; accent-color: var(--color-brand); }')

    const light = buildThemeStyleTag({}, 'light')
    expect(light).toContain('color-scheme: light;')
  })

  it('embeds the reading-font @font-face and themed scrollbar after the :root block (fork)', () => {
    const tag = buildThemeStyleTag({}, 'light')
    expect(tag).toContain("@font-face{font-family:'Plantin Cyr MT'")
    expect(tag).toContain('url(data:font/woff2;base64,')
    expect(tag).toContain('::-webkit-scrollbar-thumb')
  })

  it('wraps the declarations in a single <style>:root{} block', () => {
    const tag = buildThemeStyleTag({ '--color-accent': 'red' }, 'light')
    expect(tag.startsWith('<style>:root {')).toBe(true)
    expect(tag.endsWith('}</style>')).toBe(true)
  })

  it('ignores keys that are not recognized theme tokens', () => {
    const tag = buildThemeStyleTag({ '--not-a-theme-token': 'x', '--color-ring': 'blue' }, 'light')
    expect(tag).not.toContain('--not-a-theme-token')
    expect(tag).toContain('--color-ring: blue !important;')
  })
})

describe('resolveArtifactColorScheme', () => {
  it('maps dark to dark', () => {
    expect(resolveArtifactColorScheme('dark')).toBe('dark')
  })

  it('maps light to light', () => {
    expect(resolveArtifactColorScheme('light')).toBe('light')
  })

  it('maps paper (a fixed light-ish theme) to light', () => {
    expect(resolveArtifactColorScheme('paper')).toBe('light')
  })
})

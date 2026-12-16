/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { describe, expect, it } from 'bun:test'

import { resolveTheme } from './default-theme'

describe('resolveTheme', () => {
  it('follows the operating system when nobody has said anything', () => {
    // The product's answer for an install that has never connected and a person
    // who has never picked. Was `paper`; see the file comment for why it changed.
    expect(resolveTheme(null, null)).toBe('system')
  })

  it('lets the operator override the product default', () => {
    expect(resolveTheme(null, 'paper')).toBe('paper')
  })

  it('lets the person override the operator', () => {
    expect(resolveTheme('dark', 'paper')).toBe('dark')
  })

  it('treats an absent value and an undefined value the same', () => {
    expect(resolveTheme(undefined, undefined)).toBe('system')
  })
})

/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { afterEach, describe, expect, it } from 'bun:test'
import { useConfigStore } from '@/api/config-store'
import { proLaneDeclared } from './pro-lane'

const setConfig = (config: Record<string, unknown>) => useConfigStore.setState({ config: config as never })

describe('proLaneDeclared', () => {
  afterEach(() => setConfig({}))

  /*
   * ⚠⚠ Local mode has no `/config` at all, so the field is simply absent — and
   * absent must mean OFF. Pro is a hosted lane; a deployment that never
   * answered cannot be offering it, and a switch that can only fail is worse
   * than no switch.
   */
  it('is off when the deployment said nothing', () => {
    setConfig({})
    expect(proLaneDeclared()).toBe(false)
  })

  it('is off when the deployment said no', () => {
    setConfig({ integrationsProEnabled: false })
    expect(proLaneDeclared()).toBe(false)
  })

  it('is on only when the deployment said yes', () => {
    setConfig({ integrationsProEnabled: true })
    expect(proLaneDeclared()).toBe(true)
  })

  /** A truthy non-boolean is a malformed answer, not a yes. */
  it('refuses anything that is not the boolean true', () => {
    for (const value of ['true', 1, {}, 'yes']) {
      setConfig({ integrationsProEnabled: value })
      expect(proLaneDeclared()).toBe(false)
    }
  })
})

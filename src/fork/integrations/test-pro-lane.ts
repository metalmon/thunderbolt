/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { afterEach, beforeEach } from 'bun:test'
import { useConfigStore, type AppConfig } from '@/api/config-store'

/**
 * Stand in for a deployment that offers the Pro lane.
 *
 * ⚠ The lane is shut unless a deployment declares it, so every suite that
 * exercises a Cloud path has to say which kind of deployment it stands in for —
 * the honest default is "nobody answered, so no lane". A suite asserting the
 * refusal clears the field in its own body instead.
 *
 * The previous config is captured and restored, so a suite that configures
 * other fields keeps them and leaves nothing behind for its neighbours.
 *
 * Call at module scope, before the suite's own `describe` blocks.
 */
export const seedDeclaredProLane = (): void => {
  let previous: AppConfig

  beforeEach(() => {
    previous = useConfigStore.getState().config
    useConfigStore.setState({ config: { ...previous, integrationsProEnabled: true } })
  })

  afterEach(() => {
    useConfigStore.setState({ config: previous })
  })
}

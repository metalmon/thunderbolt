/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { afterEach, describe, expect, it } from 'bun:test'
import { render, screen } from '@testing-library/react'
import { collapseReasoningDefault, useCollapseReasoningStore } from './collapse-reasoning-store'
import { useCollapseReasoning } from './use-collapse-reasoning'

const Reader = () => <span data-testid="value">{String(useCollapseReasoning())}</span>

afterEach(() => useCollapseReasoningStore.getState().setCollapsed(collapseReasoningDefault))

describe('useCollapseReasoning', () => {
  /*
   * The point of the store. The consuming seam sits in `AssistantMessage`, which
   * upstream renders with no providers at all in its own tests; reading the setting
   * there directly threw `useDatabase must be used within a DatabaseProvider` and
   * failed 25 of them. Rendered bare, the hook must answer, not throw.
   */
  it('answers with the default where nothing has read the setting', () => {
    render(<Reader />)

    expect(screen.getByTestId('value').textContent).toBe(String(collapseReasoningDefault))
  })

  it('answers with the setting once it has been read', () => {
    useCollapseReasoningStore.getState().setCollapsed(false)

    render(<Reader />)

    expect(screen.getByTestId('value').textContent).toBe('false')
  })
})

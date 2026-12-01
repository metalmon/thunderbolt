/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { render, screen } from '@testing-library/react'
import { CollapseReasoningContext, collapseReasoningDefault } from './collapse-reasoning-context'
import { useCollapseReasoning } from './use-collapse-reasoning'

const Reader = () => <span data-testid="value">{String(useCollapseReasoning())}</span>

describe('useCollapseReasoning', () => {
  /*
   * The point of the context. The consuming seam sits in `AssistantMessage`, which
   * upstream renders with no providers at all in its own tests; reading the setting
   * there directly threw `useDatabase must be used within a DatabaseProvider` and
   * failed 25 of them. Rendered bare, the hook must answer, not throw.
   */
  it('answers with the default where no provider is mounted', () => {
    render(<Reader />)

    expect(screen.getByTestId('value').textContent).toBe(String(collapseReasoningDefault))
  })

  it('answers with the provided value where one is', () => {
    render(
      <CollapseReasoningContext.Provider value={false}>
        <Reader />
      </CollapseReasoningContext.Provider>,
    )

    expect(screen.getByTestId('value').textContent).toBe('false')
  })
})

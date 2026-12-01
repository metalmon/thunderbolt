/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { createContext, type ReactNode } from 'react'
import { useSettings } from '@/hooks/use-settings'

/** Collapsed by default when the setting is unset — and the value a subtree with no
 *  provider reads, which is what keeps the consuming seam usable in a bare render. */
export const collapseReasoningDefault = true

/**
 * A context rather than a `useSettings` call in the consuming component, for two
 * measured reasons.
 *
 * The seam sits in `AssistantMessage` — a leaf, one instance per message. Reading the
 * setting there made every message in a thread open its own settings query, and it
 * pushed `useSettings`'s requirement of a `DatabaseProvider` down onto a component
 * upstream renders bare in its own tests: 25 upstream tests failed with `useDatabase
 * must be used within a DatabaseProvider`, pointing at our hook rather than at
 * anything they were written to check.
 *
 * A context with a default has neither problem. The value is read once, where the
 * database already is, and a component rendered without the provider gets the
 * documented default instead of a throw.
 */
export const CollapseReasoningContext = createContext(collapseReasoningDefault)

/** Reads the setting once for the whole subtree. Mounted in `main-layout.tsx`. */
export const CollapseReasoningProvider = ({ children }: { children: ReactNode }) => {
  const { value } = useSettings({ collapse_reasoning_by_default: collapseReasoningDefault })
    .collapseReasoningByDefault
  return <CollapseReasoningContext.Provider value={value}>{children}</CollapseReasoningContext.Provider>
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { useEffect } from 'react'
import { create } from 'zustand'
import { useSettings } from '@/hooks/use-settings'

/** Collapsed by default when the setting is unset — and what a reader gets before the
 *  setting has been read at all, which is what keeps the consuming seam renderable
 *  outside the app's providers. */
export const collapseReasoningDefault = true

type CollapseReasoningState = { collapsed: boolean; setCollapsed: (collapsed: boolean) => void }

/**
 * A store rather than a `useSettings` call in the consuming component, for two measured
 * reasons.
 *
 * The seam sits in `AssistantMessage` — a leaf, one instance per message. Reading the
 * setting there gave every message in a thread its own settings query, and it pushed
 * `useSettings`'s requirement of a `DatabaseProvider` down onto a component upstream
 * renders bare in its own tests: 25 of them failed with `useDatabase must be used
 * within a DatabaseProvider`, naming our hook rather than anything they were written
 * to check.
 *
 * A store fixes both and costs the fork nothing where it hurts: the alternative, a
 * context, has to WRAP the layout, and prettier then reindents the whole of
 * `main-layout.tsx` — the one file two fork branches already edit and the fork's worst
 * conflict point. {@link useSyncCollapseReasoning} is a statement, not a wrapper, so
 * the invasive seam stays at two lines.
 */
export const useCollapseReasoningStore = create<CollapseReasoningState>()((set) => ({
  collapsed: collapseReasoningDefault,
  setCollapsed: (collapsed) => set({ collapsed }),
}))

/**
 * Reads the synced `collapse_reasoning_by_default` setting into the store, once for the
 * whole app. Called from `main-layout.tsx`, which is inside the database provider.
 */
export const useSyncCollapseReasoning = (): void => {
  const { value } = useSettings({ collapse_reasoning_by_default: collapseReasoningDefault }).collapseReasoningByDefault
  // An effect, not a write during render: the store lives outside React, and a
  // render-time write to it tears under concurrent rendering. Idempotent, and zustand
  // skips a set that changes nothing, so it settles in one pass.
  useEffect(() => useCollapseReasoningStore.getState().setCollapsed(value), [value])
}

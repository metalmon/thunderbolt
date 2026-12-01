/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { useCollapseReasoningStore } from './collapse-reasoning-store'

/**
 * Whether AI reasoning should render collapsed by default (live streaming preview
 * suppressed, header only). Backed by the synced `collapse_reasoning_by_default`
 * setting, which {@link useSyncCollapseReasoning} reads once into the store;
 * defaults to collapsed both when the setting is unset and before it is read.
 * Consumed by the thin seam in `reasoning-group.tsx`.
 */
export const useCollapseReasoning = (): boolean => useCollapseReasoningStore((state) => state.collapsed)

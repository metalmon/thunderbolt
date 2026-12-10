/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { useConfigStore } from '@/api/config-store'

/**
 * Fork: does this deployment offer the Pro lane at all?
 *
 * Pro had exactly one input — the user's own switch, a synced setting — which
 * says nothing about whether the deployment it runs against can reach Pro in
 * the first place. Inside a closed perimeter it cannot, so the switch offered
 * something that could only ever fail.
 *
 * The deployment now answers too, through `integrationsProEnabled` in
 * `/config`, and the two are read together at each gate:
 *
 * ```
 * Pro works = the deployment declared it AND the user left the switch on
 * ```
 *
 * ⚠⚠ Absent means off. Local mode has no `/config` at all, so the field is
 * simply missing there and the lane stays shut whatever the stored row says —
 * which is the behaviour a fresh autonomous install needs. Only the boolean
 * `true` opens it: a truthy string or number is a malformed answer, not a yes.
 *
 * ⚠ This does NOT touch the reconciled default. The stored setting keeps its
 * shipped value and its `defaultHash`, so reconcile can still tell a row the
 * user changed from one they never touched — which a per-deployment seed would
 * have destroyed, by giving the same row a different hash on every server.
 */
export const proLaneDeclared = (): boolean => useConfigStore.getState().config.integrationsProEnabled === true

/**
 * The same answer for a React caller, subscribed so a late `/config` re-renders.
 *
 * `proLaneDeclared` reads the store once and is right for the tool path, which
 * runs outside React; a component that read it that way would keep showing the
 * answer from first paint.
 */
export const useProLaneDeclared = (): boolean => useConfigStore((state) => state.config.integrationsProEnabled === true)

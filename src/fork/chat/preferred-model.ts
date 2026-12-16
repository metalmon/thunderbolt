/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

import { defaultModelId } from '@shared/defaults/models'

/**
 * Pick a model out of a list the caller already holds, by the same precedence the
 * chat resolves in SQL (`getSelectedModelQuery`).
 *
 * It has to be the same rule. A screen that disagrees with the chat about which
 * model is the default is a bug nobody reports, because each screen looks
 * self-consistent on its own.
 *
 * Order: what the person chose, then what the deployment named, then the constant
 * compiled into the build, then whatever the list offers first. The deployment's name
 * arrives from `/config` and takes the tier above the constant; the constant stays
 * because `getSelectedModelQuery` still defaults to it, and a screen that drops a tier
 * the chat keeps is how the two come to disagree. On this fork the constant names a
 * model the empty bundled catalog does not contain, so it simply never matches.
 */

/**
 * @param models - candidates, already filtered to the usable ones
 * @param chosenId - the person's own pick, if any
 * @param preferredId - the id the deployment published, if any
 */
export const pickPreferredModel = <T extends { id: string }>(
  models: readonly T[],
  chosenId: string | null | undefined,
  preferredId: string | null | undefined,
): T | undefined =>
  models.find(({ id }) => id === chosenId) ??
  models.find(({ id }) => id === preferredId) ??
  models.find(({ id }) => id === defaultModelId) ??
  models[0]

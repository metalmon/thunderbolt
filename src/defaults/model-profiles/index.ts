/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { hashValues } from '@/lib/utils'
import type { ModelProfile } from '@/types'
import { defaultModelProfileOpenRouterFree } from './openrouter'

export { defaultModelProfileDeepSeekV41Flash } from './deepseek-flash'
export { defaultModelProfileGlm53 } from './glm'
export { defaultModelProfileKimiK31Pro } from './kimi'
export { defaultModelProfileOpus55 } from './opus'
export { defaultModelProfileOpenRouterFree } from './openrouter'

/**
 * Compute hash of user-editable fields for a model profile.
 * Includes deletedAt to treat soft-delete as a user configuration choice.
 * Excludes modelId (PK) and defaultHash (the hash itself).
 */
export const hashModelProfile = (profile: ModelProfile): string =>
  hashValues([
    profile.temperature,
    profile.maxSteps,
    profile.maxAttempts,
    profile.nudgeThreshold,
    profile.useSystemMessageModeDeveloper,
    profile.toolsOverride,
    profile.linkPreviewsOverride,
    profile.chatModeAddendum,
    profile.searchModeAddendum,
    profile.researchModeAddendum,
    profile.citationReinforcementEnabled,
    profile.citationReinforcementPrompt,
    profile.nudgeFinalStep,
    profile.nudgePreventive,
    profile.nudgeRetry,
    profile.nudgeSearchFinalStep,
    profile.nudgeSearchPreventive,
    profile.nudgeSearchRetry,
    profile.providerOptions ? JSON.stringify(profile.providerOptions) : null,
    profile.deletedAt,
  ])

/**
 * All default model profiles for iteration — EMPTY, paired with the empty
 * `defaultModels` (see its header in shared/defaults/models.ts).
 *
 * The pairing is not cosmetic: `reconcileDefaults` seeds a model only when the
 * BUILD bundles a profile for its id, so a profile left here without its model
 * would be dead weight, and a model shipped without one would be silently dropped.
 * Re-adding a model means re-adding its profile in the same change — which is what
 * the 1:1 test next door enforces.
 */
export const defaultModelProfiles: ReadonlyArray<ModelProfile> = [] as const

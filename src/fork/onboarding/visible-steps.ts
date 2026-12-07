/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Which onboarding steps a deployment actually shows.
 *
 * The wizard's steps are positional (1…7) and the auth step invites the user to
 * connect Google or Microsoft. A closed-perimeter install reaches neither, so the
 * step is an invitation it cannot honour — and the backend already knows, because
 * it is the one holding (or not holding) the OAuth client ids.
 *
 * Steps are filtered rather than renumbered: every step keeps the number its
 * component is keyed on, and only navigation and the progress indicator work off
 * the visible subset. Renumbering would touch every `currentStep === n` site and
 * break the moment another step becomes conditional.
 */

/** The auth step — the only conditional one today. */
export const providerOnboardingStep = 2

/** The language step.
 *
 *  Volt asks it FIRST. Upstream puts it fifth, which is sound for a product whose
 *  source language is the one most users read: the four screens before it — the
 *  consent text, the sign-in invitation, the name prompt, the city — are prose,
 *  and the user meets them in whatever the browser or the OS negotiated. For a
 *  Russian deployment that is the wrong language three times out of four, and the
 *  question that fixes it sits behind the screens it would have fixed. */
export const languageOnboardingStep = 5

/**
 * The fork's walk over upstream's step list: ask the language first, and drop the
 * sign-in step where the deployment holds no OAuth client id.
 *
 * Order only — no renumbering. Every step keeps the number its component is keyed
 * on, so this stays a one-line seam in the hook and nothing downstream has to know.
 *
 * @param steps - upstream's list, from `getOnboardingSteps`
 * @param hasOAuthProviders - from `selectHasOAuthProviders`
 */
export const forkOnboardingSteps = <T extends number>(steps: readonly T[], hasOAuthProviders: boolean): T[] => {
  const offered = steps.filter((step) => hasOAuthProviders || step !== providerOnboardingStep)
  const language = offered.filter((step) => step === languageOnboardingStep)
  return [...language, ...offered.filter((step) => step !== languageOnboardingStep)]
}

/**
 * The step to actually show for `step` — itself when the walk still holds it, else
 * the one upstream would have moved to next.
 *
 * A step can name a screen this deployment hides: the persisted
 * `onboarding_current_step`, or `resolveOnboardingStep`'s own fallback, both of
 * which are computed against upstream's unfiltered list. Left alone that is a dead
 * end — the step is absent from the walk, so `canGoBack`, `canSkip` and
 * `canGoNext` are all false at once and the screen has no exit.
 *
 * The search runs over a numerically sorted copy on purpose: the walk's own order
 * no longer ascends once the language step moves to the front.
 *
 * @param steps - the walk, from {@link forkOnboardingSteps}
 * @param step - the step asked for
 */
export const visibleStepFor = <T extends number>(steps: readonly T[], step: T): T => {
  if (steps.includes(step)) {
    return step
  }
  return [...steps].sort((a, b) => a - b).find((candidate) => candidate > step) ?? steps[0] ?? step
}

/** Every step the wizard can show, in order. The last is the celebration.
 *  Kept in step with upstream's `onboardingStepCount`, which cannot be imported
 *  here (the hook that declares it imports this file); `visible-steps.test.ts`
 *  asserts the two agree, so an upstream step addition fails loudly instead of
 *  silently shortening the wizard. */
export const allOnboardingSteps = [1, 2, 3, 4, 5, 6, 7] as const

export type OnboardingStepNumber = (typeof allOnboardingSteps)[number]

/**
 * The steps to show, given whether the deployment can offer any OAuth integration.
 *
 * @param hasOAuthProviders - from `selectHasOAuthProviders`
 */
/** Steps an autonomous install cannot complete: the sign-in invitation (2), the
 *  location search, which geocodes through `/v1/locations` (4), and the passkey
 *  enrolment, which registers against `/passkey/*` (6). The wizard opens for
 *  anyone whose `user_has_completed_onboarding` is unset, local mode included,
 *  so without this it would walk them into three dead ends. */
const backendOnlySteps = [providerOnboardingStep, 4, 6]

export const visibleOnboardingSteps = (hasOAuthProviders: boolean, localMode: boolean): OnboardingStepNumber[] => {
  if (localMode) {
    return allOnboardingSteps.filter((step) => !backendOnlySteps.includes(step))
  }
  return hasOAuthProviders
    ? [...allOnboardingSteps]
    : allOnboardingSteps.filter((step) => step !== providerOnboardingStep)
}

/**
 * The next visible step after `current`, or `current` when it is already the last.
 *
 * A `current` that is not itself visible (a hidden step reached by a stale link or
 * a config that changed mid-wizard) advances to the first visible step after it
 * rather than getting stuck.
 *
 * @param steps - the visible steps, in order
 * @param current - the step being left
 */
export const nextVisibleStep = (steps: readonly number[], current: number): number =>
  steps.find((step) => step > current) ?? steps[steps.length - 1] ?? current

/**
 * The previous visible step before `current`, or `current` when it is the first.
 *
 * @param steps - the visible steps, in order
 * @param current - the step being left
 */
export const prevVisibleStep = (steps: readonly number[], current: number): number =>
  [...steps].reverse().find((step) => step < current) ?? steps[0] ?? current

/** The step that ends the wizard. */
export const lastVisibleStep = (steps: readonly number[]): number => steps[steps.length - 1] ?? 1

/** Where `current` sits among the visible steps, 1-based — what the progress dots
 *  should highlight once a step can be missing. */
export const visibleStepPosition = (steps: readonly number[], current: number): number => {
  const index = steps.indexOf(current)
  return index === -1 ? 1 : index + 1
}

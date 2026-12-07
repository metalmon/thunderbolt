/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'
import { onboardingStepCount } from '@/hooks/use-onboarding-state'
import {
  allOnboardingSteps,
  lastVisibleStep,
  nextVisibleStep,
  prevVisibleStep,
  providerOnboardingStep,
  forkOnboardingSteps,
  languageOnboardingStep,
  visibleOnboardingSteps,
  visibleStepFor,
  visibleStepPosition,
} from './visible-steps'

/** Upstream's own lists, as `getOnboardingSteps` returns them. Copied rather than
 *  imported so a reorder there fails these tests loudly instead of moving with them. */
const connectedSteps = [1, 2, 3, 4, 5, 6, 11, 7] as const
const standaloneSteps = [1, 8, 9, 10, 3, 5, 11, 7] as const

const withProviders = visibleOnboardingSteps(true, false)
const withoutProviders = visibleOnboardingSteps(false, false)

describe('visibleOnboardingSteps', () => {
  it('shows every step when the deployment can offer an integration', () => {
    expect(withProviders).toEqual([...allOnboardingSteps])
  })

  // The guard the file header promises: upstream owns the step count, and a step
  // added there must widen this list, or navigation silently ends the wizard early.
  it('covers every step upstream declares', () => {
    expect(allOnboardingSteps).toHaveLength(onboardingStepCount)
    expect(lastVisibleStep(withProviders)).toBe(onboardingStepCount)
  })

  it('drops only the auth step when it cannot', () => {
    expect(withoutProviders).toEqual([1, 3, 4, 5, 6, 7])
    expect(withoutProviders).not.toContain(providerOnboardingStep)
  })
})

describe('navigation', () => {
  it('steps over the hidden step in both directions', () => {
    expect(nextVisibleStep(withoutProviders, 1)).toBe(3)
    expect(prevVisibleStep(withoutProviders, 3)).toBe(1)
  })

  it('still walks one at a time when nothing is hidden', () => {
    expect(nextVisibleStep(withProviders, 1)).toBe(2)
    expect(prevVisibleStep(withProviders, 3)).toBe(2)
  })

  it('stops at the ends rather than running off', () => {
    expect(nextVisibleStep(withoutProviders, onboardingStepCount)).toBe(onboardingStepCount)
    expect(prevVisibleStep(withoutProviders, 1)).toBe(1)
  })

  // Reached by a config that changed mid-wizard, or a restored session.
  it('escapes a step that is no longer visible instead of getting stuck', () => {
    expect(nextVisibleStep(withoutProviders, providerOnboardingStep)).toBe(3)
    expect(prevVisibleStep(withoutProviders, providerOnboardingStep)).toBe(1)
  })
})

describe('progress', () => {
  it('ends on the celebration either way', () => {
    expect(lastVisibleStep(withProviders)).toBe(onboardingStepCount)
    expect(lastVisibleStep(withoutProviders)).toBe(onboardingStepCount)
  })

  // The dots count visible steps, so hiding one drops a dot and the third
  // visible step highlights the third dot — not the fourth.
  it('positions the dots against the visible steps', () => {
    expect(withoutProviders).toHaveLength(onboardingStepCount - 1)
    expect(visibleStepPosition(withoutProviders, 4)).toBe(3)
    expect(visibleStepPosition(withProviders, 4)).toBe(4)
  })

  it('falls back to the first position for an unknown step', () => {
    expect(visibleStepPosition(withoutProviders, providerOnboardingStep)).toBe(1)
  })
})

describe('local mode', () => {
  // The wizard opens for anyone whose `user_has_completed_onboarding` is unset,
  // local mode included. Three of its steps cannot be completed without a
  // backend — the sign-in invitation, the location search (`/v1/locations`) and
  // the passkey enrolment (`/passkey/*`) — so they must not be offered at all.
  it('drops the sign-in, location and passkey steps', () => {
    expect(visibleOnboardingSteps(true, true)).toEqual([1, 3, 5, 7])
  })

  // Local mode wins over the OAuth answer: that flag describes a deployment we
  // are not talking to.
  it('ignores the OAuth-providers answer', () => {
    expect(visibleOnboardingSteps(false, true)).toEqual(visibleOnboardingSteps(true, true))
  })

  // The wizard still has to end on the celebration step, or `lastVisibleStep`
  // would leave it with nowhere to finish.
  it('still ends on the celebration step', () => {
    const steps = visibleOnboardingSteps(true, true)
    expect(steps[steps.length - 1]).toBe(allOnboardingSteps[allOnboardingSteps.length - 1])
  })
})

describe('forkOnboardingSteps', () => {
  // Every screen after this one is prose — the consent text, the name prompt, the
  // celebration. Asking the language fifth means four screens in a language the
  // user never chose.
  it('asks the language before anything else', () => {
    expect(forkOnboardingSteps(connectedSteps, true)[0]).toBe(languageOnboardingStep)
    expect(forkOnboardingSteps(standaloneSteps, true)[0]).toBe(languageOnboardingStep)
  })

  it('keeps the rest of the order', () => {
    expect(forkOnboardingSteps(connectedSteps, true)).toEqual([5, 1, 2, 3, 4, 6, 11, 7])
    expect(forkOnboardingSteps(standaloneSteps, true)).toEqual([5, 1, 8, 9, 10, 3, 11, 7])
  })

  it('drops the sign-in step where the deployment holds no client id', () => {
    expect(forkOnboardingSteps(connectedSteps, false)).toEqual([5, 1, 3, 4, 6, 11, 7])
  })

  // `lastVisibleStep` and the dialog's `isCelebration` both read the tail.
  it('still ends on the celebration step', () => {
    for (const steps of [connectedSteps, standaloneSteps]) {
      for (const hasProviders of [true, false]) {
        const walk = forkOnboardingSteps(steps, hasProviders)
        expect(walk[walk.length - 1]).toBe(7)
      }
    }
  })

  it('loses no other step', () => {
    expect([...forkOnboardingSteps(connectedSteps, true)].sort()).toEqual([...connectedSteps].sort())
  })
})

describe('visibleStepFor', () => {
  // The defect this closes: a persisted (or fallback) step can name the sign-in
  // screen on a deployment that hides it. The step is then absent from the walk,
  // so back, skip and continue are ALL disabled — a Google invitation with no way
  // out, which is what the customer photographed.
  it('steps over a step the deployment no longer shows', () => {
    const walk = forkOnboardingSteps(connectedSteps, false)
    expect(visibleStepFor(walk, providerOnboardingStep)).toBe(3)
  })

  it('leaves a visible step alone', () => {
    const walk = forkOnboardingSteps(connectedSteps, false)
    for (const step of walk) {
      expect(visibleStepFor(walk, step)).toBe(step)
    }
  })
})

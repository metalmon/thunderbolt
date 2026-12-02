/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, test } from 'bun:test'
import {
  defaultModelDeepSeekV41Flash,
  defaultModelGlm53,
  defaultModelKimiK31Pro,
  defaultModelOpus55,
} from '@shared/defaults/models'
import { deriveEvalModelMatrix, evalModelSlugs, evalModels, evalReferenceModels, getScenarios } from './scenarios'

describe('eval model matrix', () => {
  test('tracks every shipped default model with a stable slug and production engine', () => {
    // Fork: the matrix is the fork's three reference models, not `defaultModels` — which
    // this fork ships empty. Kimi K3.1 Pro is left out on purpose: it is served through
    // Tinfoil, a lane the closed perimeter does not have, and a bare `bun run eval` takes
    // the whole matrix. It still carries a slug and a judge, so the guardrail below holds.
    expect(evalModels).toEqual([
      { id: defaultModelOpus55.id, name: 'opus', engineName: 'pi' },
      { id: defaultModelDeepSeekV41Flash.id, name: 'flash', engineName: 'pi' },
      { id: defaultModelGlm53.id, name: 'glm', engineName: 'pi' },
    ])
    expect(evalModelSlugs[defaultModelKimiK31Pro.id]).toBe('kimi')
  })

  test('fails loudly when a shipped model has no stable slug', () => {
    const newDefault = { ...defaultModelOpus55, id: 'new-model-id', name: 'New Model' }

    expect(() => deriveEvalModelMatrix([...evalReferenceModels, newDefault], evalModelSlugs)).toThrow(
      'Missing eval slug for default model "New Model" (new-model-id)',
    )
  })
})

describe('getScenarios', () => {
  test('includes the engine in ids and filters by engine', () => {
    const scenarios = getScenarios(['glm'], ['search'], ['pi'])

    expect(scenarios.length).toBeGreaterThan(0)
    expect(scenarios.every((scenario) => scenario.engineName === 'pi')).toBe(true)
    expect(scenarios.every((scenario) => scenario.id.startsWith('glm/pi/search/'))).toBe(true)
    expect(getScenarios(['glm'], ['search'], ['legacy'])).toEqual([])
  })

  test('does not require citations for stable chat prompts', () => {
    const stablePromptIds = ['C8', 'C12', 'VC3', 'VC4', 'VC7', 'VC9']
    const scenarios = getScenarios(['opus'], ['chat'], ['pi'])

    for (const promptId of stablePromptIds) {
      const scenario = scenarios.find(({ id }) => id.endsWith(`/${promptId}`))
      expect(scenario?.criteria).toEqual({ mustProduceOutput: true })
    }
  })
})

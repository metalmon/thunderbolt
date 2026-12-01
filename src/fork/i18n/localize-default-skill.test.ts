/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { defaultSkills } from '@/defaults/skills'
import { defaultSkillsRu } from '@/defaults/skills-ru'
import { localizeDefaultSkill } from './localize-default-skill'

describe('localizeDefaultSkill', () => {
  /*
   * The one that matters. A skill upstream adds arrives with an English label and
   * description, and this map is the only thing that would translate them — but a
   * missing entry is silent: the skill simply renders in English in the middle of a
   * Russian slash menu, which is how the three Office skills shipped untranslated
   * at 0.1.174. Nothing failed, because nothing was asked.
   */
  it('ships a Russian label and description for every built-in skill', () => {
    const translated = new Set(defaultSkillsRu.map((skill) => skill.id))
    const untranslated = defaultSkills.filter((skill) => !translated.has(skill.id)).map((skill) => skill.label)

    expect(untranslated).toEqual([])
  })

  it('swaps only what a human reads, leaving the model-facing instruction alone', () => {
    const [skill] = defaultSkills
    const localized = localizeDefaultSkill(skill, 'ru')

    expect(localized.label).not.toBe(skill.label)
    expect(localized.instruction).toBe(skill.instruction)
    expect(localized.id).toBe(skill.id)
  })

  it('leaves every other locale untouched', () => {
    const [skill] = defaultSkills

    expect(localizeDefaultSkill(skill, 'en')).toBe(skill)
  })

  it('passes a skill it has no translation for through unchanged', () => {
    const mine = { id: 'not-a-default', label: 'My skill', description: 'Mine.' }

    expect(localizeDefaultSkill(mine, 'ru')).toBe(mine)
  })
})

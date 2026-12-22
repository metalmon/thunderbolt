/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'bun:test'

import { mayReleaseUnboundSlot } from './unbound-without-credentials'

describe('mayReleaseUnboundSlot', () => {
  it('отпускает слот, когда учётных данных нет', () => {
    // Ровно состояние ПОСЛЕ выхода при мёртвом сервере: токен стёрт,
    // слот с владельцем, сервер молчит. Без этого человек возвращался на тот же экран.
    expect(mayReleaseUnboundSlot('unbound', false)).toBe(true)
  })

  it('НЕ отпускает, пока учётные данные есть', () => {
    // ⚠⚠ Это граница с правилом апстрима «a failed request says nothing»: если токен
    // есть, упавший запрос ничего не говорит о владельце, и отпускать слот нельзя.
    expect(mayReleaseUnboundSlot('unbound', true)).toBe(false)
  })

  it('и не трогает прочие состояния', () => {
    // Свежая установка и обычная работа — `ready`; смена учётки — `switching`.
    for (const status of ['ready', 'switching', 'failed'] as const) {
      expect(mayReleaseUnboundSlot(status, false)).toBe(false)
    }
  })
})

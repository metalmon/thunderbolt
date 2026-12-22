/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, expect, it } from 'bun:test'

import {
  forgetSignedOutHere,
  mayReleaseUnboundSlot,
  rememberSignedOutHere,
  shouldReleaseUnboundSlot,
  signedOutHere,
} from './unbound-without-credentials'

describe('mayReleaseUnboundSlot', () => {
  it('отпускает слот, когда с устройства вышли', () => {
    // Ровно состояние ПОСЛЕ выхода при мёртвом сервере: слот с владельцем,
    // сервер молчит. Без этого человек возвращался на тот же экран.
    expect(mayReleaseUnboundSlot('unbound', true)).toBe(true)
  })

  it('⚠⚠ НЕ отпускает, пока не выходили: это обычная офлайн-перезагрузка', () => {
    // Граница с правилом апстрима «a failed request says nothing». Вторая редакция
    // правила отпускала слот «когда нет токена» — и этим сняла экран ожидания у
    // шести апстримных тестов «offline wait». Сессию держит не только токен: в
    // режиме токена есть ещё кука Better Auth на том же источнике, так что
    // «токена нет» не значит «войти нечем».
    expect(mayReleaseUnboundSlot('unbound', false)).toBe(false)
  })

  it('и не трогает прочие состояния', () => {
    // Свежая установка и обычная работа — `ready`; смена учётки — `switching`.
    for (const status of ['ready', 'switching', 'failed'] as const) {
      expect(mayReleaseUnboundSlot(status, true)).toBe(false)
    }
  })
})

describe('метка «отсюда вышли»', () => {
  beforeEach(() => forgetSignedOutHere())

  it('свежая установка метки не несёт', () => {
    expect(signedOutHere()).toBe(false)
    expect(shouldReleaseUnboundSlot('unbound')).toBe(false)
  })

  it('выход её ставит, и она переживает перезагрузку', () => {
    // Хранилище то же самое, что читает следующая загрузка страницы, — в этом вся
    // суть: выход заканчивается `location.replace('/signed-out')` или перезагрузкой.
    rememberSignedOutHere()
    expect(signedOutHere()).toBe(true)
    expect(shouldReleaseUnboundSlot('unbound')).toBe(true)
  })

  it('вход её снимает, и ожидание снова работает', () => {
    rememberSignedOutHere()
    forgetSignedOutHere()
    expect(shouldReleaseUnboundSlot('unbound')).toBe(false)
  })

  it('повторный выход не ломается о уже стоящую метку', () => {
    rememberSignedOutHere()
    rememberSignedOutHere()
    expect(signedOutHere()).toBe(true)
  })
})

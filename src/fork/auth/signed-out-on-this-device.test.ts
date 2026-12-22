/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

import { beforeEach, describe, expect, it } from 'bun:test'

import {
  forgetSignedOutHere,
  mayReleaseUnboundSlot,
  rememberSignedOutHere,
  shouldReleaseUnboundSlot,
  signedOutHere,
} from './signed-out-on-this-device'

describe('mayReleaseUnboundSlot', () => {
  it('отпускает слот, когда с устройства вышли', () => {
    // Ровно состояние ПОСЛЕ выхода при мёртвом сервере: слот с владельцем,
    // сервер молчит. Без этого человек возвращался на тот же экран.
    expect(mayReleaseUnboundSlot('unbound', true)).toBe(true)
  })

  it('⚠⚠ НЕ отпускает, пока не выходили: это обычная офлайн-перезагрузка', () => {
    // Граница с правилом апстрима «a failed request says nothing». Прежняя редакция
    // отпускала слот «когда нет токена» — и этим сняла экран ожидания у шести
    // апстримных тестов «offline wait». Устройство не может судить о своих учётных
    // данных: под SSO сессию держит кука, а она `httpOnly` и из JS не видна.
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

  it('выход её ставит, и живёт она в хранилище, а не в памяти', () => {
    // ⚠ В этом вся суть: выход заканчивается уходом со страницы
    // (`location.replace('/signed-out')` или перезагрузкой), и всё, что не в
    // `localStorage`, следующая загрузка не увидит. Сам уход здесь не
    // воспроизводится — проверяется хранилище, которое его переживёт.
    rememberSignedOutHere()
    expect(localStorage.getItem('volt_signed_out_here')).not.toBeNull()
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

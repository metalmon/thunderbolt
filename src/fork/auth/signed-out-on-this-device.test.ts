/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

import { beforeEach, describe, expect, it } from 'bun:test'

import {
  forgetSignedOutHere,
  rememberSignedOutHere,
  shouldOpenFreshSlot,
  signedOutHere,
} from './signed-out-on-this-device'

describe('shouldOpenFreshSlot', () => {
  it('вышли, слот востребован — открыть ничейный', () => {
    expect(shouldOpenFreshSlot(true, true)).toBe(true)
  })

  it('⚠⚠ не выходили — не трогать ничего, это обычная офлайн-перезагрузка', () => {
    // Граница с правилом апстрима «a failed request says nothing». Устройство не
    // может судить о своих учётных данных: под SSO сессию держит кука, а она
    // `httpOnly` и из JS не видна.
    expect(shouldOpenFreshSlot(false, true)).toBe(false)
  })

  it('слот и так ничейный — уходить некуда и незачем', () => {
    // Свежая автономная установка: слот ничейный ПО ОПРЕДЕЛЕНИЮ. Если бы правило
    // срабатывало и здесь, каждый её запуск заводил бы ещё один слот.
    expect(shouldOpenFreshSlot(true, false)).toBe(false)
    expect(shouldOpenFreshSlot(false, false)).toBe(false)
  })
})

describe('метка «отсюда вышли»', () => {
  beforeEach(() => forgetSignedOutHere())

  it('свежая установка метки не несёт', () => {
    expect(signedOutHere()).toBe(false)
  })

  it('выход её ставит, и живёт она в хранилище, а не в памяти', () => {
    // ⚠ В этом вся суть: выход заканчивается уходом со страницы, и всё, что не в
    // `localStorage`, следующая загрузка не увидит.
    rememberSignedOutHere()
    expect(localStorage.getItem('volt_signed_out_here')).not.toBeNull()
  })

  it('⚠⚠ и снимается — иначе цикл перезагрузок', () => {
    // Отказ первой редакции, найденный ревью: метку снимал только крючок, который
    // эта правка убрала. Вошёл по уцелевшей куке → переключение на слот владельца →
    // перезагрузка → метка на месте → снова уводит на ничейный → и так без конца.
    rememberSignedOutHere()
    forgetSignedOutHere()
    expect(signedOutHere()).toBe(false)
    expect(shouldOpenFreshSlot(signedOutHere(), true)).toBe(false)
  })

  it('повторный выход не ломается о уже стоящую метку', () => {
    rememberSignedOutHere()
    rememberSignedOutHere()
    expect(signedOutHere()).toBe(true)
  })
})

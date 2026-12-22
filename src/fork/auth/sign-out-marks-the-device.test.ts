/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Выход обязан оставлять след на устройстве.
 *
 * ⚠⚠ Тест именно на ШОВ, а не на предикат, и вот почему. Предикат был верен и в
 * прошлой редакции — красным было место его вызова: условие написали как
 * `getAuthToken() || isSsoMode()`, и в контуре с Keycloak оно не выполнялось
 * никогда. Тест на предикат это пропустил, потому что предикату довод подавали
 * прямо. Заказчик нашёл дефект на собранном двоичном файле 22.12.2026.
 *
 * Поэтому проверяется цепочка целиком: `signOutAndLeave` → метка → решение
 * ворот. Сервер и уход со страницы подменены, потому что проверяются не они.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

import { signOutAndLeave } from '@/lib/sign-out'
import { forgetSignedOutHere, shouldOpenFreshSlot, signedOutHere } from './signed-out-on-this-device'

/** Как `AuthClient`, но ровно в той части, которую трогает `signOutAndLeave`. */
const clientAnswering = (answer: unknown) =>
  ({ signOut: mock(async () => answer) }) as unknown as Parameters<typeof signOutAndLeave>[0]

const leaving = { replace: mock(() => {}), reload: mock(() => {}) }
let restoreLocation: (() => void) | undefined

beforeEach(() => {
  forgetSignedOutHere()
  leaving.replace.mockClear()
  leaving.reload.mockClear()
  const original = window.location
  // Уход со страницы в наборе не нужен и не возможен; подменяется только он.
  Object.defineProperty(window, 'location', { value: leaving, writable: true, configurable: true })
  restoreLocation = () => Object.defineProperty(window, 'location', { value: original, configurable: true })
})

afterEach(() => restoreLocation?.())

describe('выход с устройства', () => {
  it('⚠⚠ при МЁРТВОМ сервере всё равно метит устройство, и ворота его отпускают', async () => {
    // Тот самый случай: сервер стенда не отвечает, запрос сессии падает с
    // ERR_CONNECTION_TIMED_OUT. Недоступный сервер — не отказ (`signOutWasRefused`).
    const client = clientAnswering(Promise.reject(new TypeError('Failed to fetch')))
    const left = await signOutAndLeave(client, async () => {})

    expect(left).toBe(true)
    expect(signedOutHere()).toBe(true)
    // Это и есть то, чего человек не дождался: следующая загрузка откроет ничейный
    // слот, а не встанет на экране ожидания и не покажет чужие переписки.
    expect(shouldOpenFreshSlot(signedOutHere(), true)).toBe(true)
  })

  it('при живом сервере — так же', async () => {
    const client = clientAnswering({ data: { success: true }, error: null })
    expect(await signOutAndLeave(client, async () => {})).toBe(true)
    expect(signedOutHere()).toBe(true)
  })

  it('⚠ ОТКАЗ сервера метки не ставит: человек никуда не вышел', async () => {
    const client = clientAnswering({ data: null, error: { status: 403, code: 'SIGN_OUT_FORBIDDEN' } })
    expect(await signOutAndLeave(client, async () => {})).toBe(false)
    expect(signedOutHere()).toBe(false)
    expect(shouldOpenFreshSlot(signedOutHere(), true)).toBe(false)
  })

  it('и до выхода правило молчит, то есть слот владельца открывается как прежде', () => {
    expect(shouldOpenFreshSlot(signedOutHere(), true)).toBe(false)
  })
})

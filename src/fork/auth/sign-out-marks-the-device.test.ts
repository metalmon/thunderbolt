/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Выход обязан оставлять след на устройстве.
 *
 * ⚠⚠ Тест именно на ШОВ, а не на предикат, и вот почему. Предикат был верен и
 * вчера — красным было место его вызова: условие написали как
 * `getAuthToken() || isSsoMode()`, и в контуре с Keycloak оно не выполнялось
 * никогда. Тест на предикат это пропустил, потому что предикату довод подавали
 * прямо. Заказчик нашёл дефект на собранном двоичном файле 22.12.2026.
 *
 * Поэтому проверяется цепочка целиком: `signOutAndLeave` → метка → решение
 * ворот. Сервер и переход подменены, потому что проверяется не они.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'

import { signOutAndLeave } from '@/lib/sign-out'
import { forgetSignedOutHere, shouldReleaseUnboundSlot, signedOutHere } from './unbound-without-credentials'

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
    // Тот самый случай: `ai.metall.com` не отвечает, `/api/auth/get-session` даёт
    // ERR_CONNECTION_TIMED_OUT. Недоступный сервер — не отказ (`signOutWasRefused`).
    const client = clientAnswering(Promise.reject(new TypeError('Failed to fetch')))
    const left = await signOutAndLeave(client, async () => {})

    expect(left).toBe(true)
    expect(signedOutHere()).toBe(true)
    // Это и есть то, чего человек не дождался вчера: следующая загрузка не встанет
    // на экране ожидания, а покажет вход.
    expect(shouldReleaseUnboundSlot('unbound')).toBe(true)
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
    expect(shouldReleaseUnboundSlot('unbound')).toBe(false)
  })

  it('и до выхода ворота держат ожидание, как хочет апстрим', () => {
    expect(shouldReleaseUnboundSlot('unbound')).toBe(false)
  })
})

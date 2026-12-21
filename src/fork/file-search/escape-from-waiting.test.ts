/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Из экрана ожидания обязан быть выход.
 *
 * ⚠⚠ Это инвариант НА ИСХОДНИКЕ, и его предел назван честно: он не
 * проверяет ни задержку, ни само нажатие — только то, что выход из ветви
 * ожидания не исчез. Зато именно этот риск здесь главный: файл АПСТРИМНЫЙ,
 * форк его раньше не трогал, и при следующей синхронизации правка уйдёт
 * МОЛЧА — приложение соберётся, а выйти без сервера снова будет нельзя.
 *
 * Поддельных таймеров в наборе нет, а ждать пять секунд в тесте — плохой
 * обмен; заводить ради теста проп в продукте — хуже того.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Разрешается относительно этого файла: набор идёт как `bun test --cwd=src`.
const screen = readFileSync(
  resolve(import.meta.dirname, '../../components/local-data-switch-screen.tsx'),
  'utf8',
)

describe('экран ожидания сервера', () => {
  it('предлагает выход, а не только волчок', () => {
    const waiting = screen.slice(screen.indexOf('isWaitingForNetwork && ('))
    // Граница — заголовок ветви отказа; спецсимволов в маркере нет.
    const branch = waiting.slice(0, waiting.indexOf("Couldn't switch accounts"))
    expect(branch).toContain('onClick={onSignOut}')
  })

  it('но не сразу — иначе он мелькает на каждом запуске', () => {
    expect(screen).toContain('signOutAppearsAfterMs')
    expect(screen).toContain('canLeave')
  })

  it('и БЕЗ «Перезагрузить»: при мёртвом сервере она вернёт сюда же', () => {
    const waiting = screen.slice(screen.indexOf('isWaitingForNetwork && ('))
    // Граница — заголовок ветви отказа; спецсимволов в маркере нет.
    const branch = waiting.slice(0, waiting.indexOf("Couldn't switch accounts"))
    expect(branch).not.toContain('window.location.reload')
  })
})

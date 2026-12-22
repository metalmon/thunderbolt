/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

import { beforeEach, describe, expect, it } from 'bun:test'

import { useConfigStore } from '@/api/config-store'
import { useLocalSettingsStore } from '@/stores/local-settings-store'
import { canLeaveUnreachableServer } from './leave-unreachable-server'

const withServer = (cloudUrl: string, configReachable: boolean) => {
  useLocalSettingsStore.setState({ cloudUrl })
  useConfigStore.setState({ configReachable })
}

beforeEach(() => withServer('', true))

describe('canLeaveUnreachableServer', () => {
  it('сервер настроен и не отвечает — уход предлагается', () => {
    // Положение заказчика: Keycloak недостижим, войти некуда, и это
    // единственное оставшееся действие.
    withServer('https://ai.example/v1', false)
    expect(canLeaveUnreachableServer()).toBe(true)
  })

  it('⚠ сервер отвечает — не предлагается: уходить не от чего', () => {
    // Цель 4: на здоровой установке не появляется ничего нового.
    withServer('https://ai.example/v1', true)
    expect(canLeaveUnreachableServer()).toBe(false)
  })

  it('сервера нет вовсе — уже автономный режим, уходить неоткуда', () => {
    withServer('', false)
    expect(canLeaveUnreachableServer()).toBe(false)
  })
})

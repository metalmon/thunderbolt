/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

import { useConfigStore } from '@/api/config-store'
import { rememberSignedOutHere } from '@/fork/auth/signed-out-on-this-device'
import { clearAuthToken } from '@/lib/auth-token'
import { clearCachedSession } from '@/lib/session-cache'
import { setSyncEnabled } from '@/db/powersync/sync-state'
import { getLocalSetting, useLocalSettingsStore } from '@/stores/local-settings-store'

/**
 * Уйти с сервера, до которого не достучаться.
 *
 * Апстримный `disconnectUnclaimedServer` отвечает на свой вопрос — «можно ли
 * забыть сервер, которым я НЕ пользовался» — и после первого же входа бросает
 * (`server-connection.ts:33-35`). Вопрос здесь другой: организация недостижима,
 * и человеку нужно работать дальше.
 *
 * Пустой `cloudUrl` и есть автономный режим: апстрим читает его так везде.
 *
 * Спека: `docs/superpowers/specs/2026-12-22-leaving-an-unreachable-organization-design.md`.
 */

/**
 * Можно ли предложить уход: сервер настроен И не отвечает.
 *
 * ⚠ `configReachable` живёт память сессии и гаснет в разборе ответа
 * (`api/config.ts:31-36`), в том числе на пути «взял значение из кеша» — то есть
 * признак честен и тогда, когда кеш по-прежнему уверяет, что это развёртывание
 * организации. Побочное следствие названо в спеке: одна неудачная попытка при
 * старте оставляет предложение до перезагрузки даже на здоровой установке.
 */
export const canLeaveUnreachableServer = (): boolean =>
  Boolean(getLocalSetting('cloudUrl')) && !useConfigStore.getState().configReachable

/**
 * Забыть недостижимый сервер и остаться на устройстве.
 *
 * ⚠⚠ Метка «отсюда вышли» ставится ОБЯЗАТЕЛЬНО, и это не уборка. С пустым
 * адресом клиент сам отвечает «никто не вошёл» (`auth-context.tsx:88-91`), а
 * подписчик сессии на такой ответ зовёт `releaseSignedOutLocalData` — то есть
 * без метки открылся бы слот прежнего владельца, и вышедший увидел бы чужие
 * переписки. Метка уводит следующую загрузку на ничейный слот. Найдено ревью.
 *
 * ⚠ Кеш конфига стирается, иначе `authMode: 'oidc'` переживёт уход и приложение
 * продолжит считать себя установкой организации. На сборке с вшитым
 * `VITE_AUTH_MODE=sso` это не поможет — такая сборка считает себя SSO независимо
 * от кеша, — и там уход означает ровно «адреса нет», что верно.
 */
export const leaveUnreachableServer = async (): Promise<void> => {
  // Читается на каждой загрузке, поэтому установка с уцелевшим признаком
  // продолжала бы пытаться выгружать в сервер, которого нет.
  await setSyncEnabled(false)
  clearAuthToken()
  clearCachedSession()
  rememberSignedOutHere()
  useConfigStore.setState({ config: {}, configLoaded: true, configReachable: true })
  useLocalSettingsStore.setState({ cloudUrl: '', serverHasAuthenticated: false })
  window.location.reload()
}

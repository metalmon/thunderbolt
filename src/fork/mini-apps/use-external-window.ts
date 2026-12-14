/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import type { UnlistenFn } from '@tauri-apps/api/event'
import { listen } from '@tauri-apps/api/event'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useEffect, useEffectEvent } from 'react'
import { useMiniApps } from '@/mini-apps/use-mini-apps'
import { isTauri } from '@/lib/platform'
import { isMiniAppOrigin } from './external-window'

/**
 * Имя события обязано совпадать с `OPEN_EXTERNAL_EVENT` в
 * `src-tauri/src/fork_main_window.rs`. Расхождение беззвучно: обработчик в Rust
 * отработает, событие уйдёт, слушать его будет некому, и печать снова станет
 * «нажал и тишина».
 */
const OPEN_EXTERNAL_EVENT = 'fork-mini-app-open-external'

type ListenToExternal = (handler: (event: { payload: string }) => void) => Promise<UnlistenFn>

type Dependencies = {
  listen?: ListenToExternal
  open?: (url: string) => Promise<unknown>
}

/** В вебе события нет и слушать нечего: подписка вырождается в пустую. */
const listenToExternal: ListenToExternal = async (handler) => {
  if (!isTauri()) {
    return () => {}
  }
  return listen(OPEN_EXTERNAL_EVENT, (event) => handler({ payload: String(event.payload) }))
}

/**
 * Открывает системным браузером адрес, который кадр мини-аппа просил показать
 * новым окном.
 *
 * Сторона Rust отказывает такому запросу ВСЕГДА и лишь передаёт адрес сюда
 * (см. `fork_main_window.rs`). Решение принимается здесь, потому что реестр
 * мини-аппов приезжает с сервера и собранному заранее двоичному файлу
 * неизвестен.
 *
 * @param apps - мини-аппы, как их отдал сервер; из них берутся допустимые
 *   происхождения
 */
export const useMiniAppExternalWindow = (
  apps: readonly { url: string }[],
  { listen: subscribe = listenToExternal, open = openUrl }: Dependencies = {},
): void => {
  // Реестр приезжает позже подписки и меняется; без этого обработчик замкнул бы
  // пустой список и молча отвергал бы всё до перезапуска.
  const onRequest = useEffectEvent((url: string) => {
    const allowed = apps.map((app) => app.url)
    if (isMiniAppOrigin(url, allowed)) {
      void open(url)
    }
  })

  useEffect(() => {
    let unlisten: UnlistenFn | undefined
    let cancelled = false
    void subscribe((event) => onRequest(event.payload)).then((stop) => {
      if (cancelled) {
        stop()
        return
      }
      unlisten = stop
    })
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [subscribe])
}

/**
 * Тот же крючок, но реестр он берёт сам.
 *
 * Существует ради шва: в апстримном файле остаётся один импорт и один вызов,
 * а чтение реестра — здесь, у форка. Проверяется через [useMiniAppExternalWindow],
 * которому реестр передают доводом.
 */
export const useMiniAppExternalWindowFromRegistry = (): void => {
  useMiniAppExternalWindow(useMiniApps().apps)
}

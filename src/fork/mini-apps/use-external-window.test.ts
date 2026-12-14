/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import { act, renderHook } from '@testing-library/react'
import { describe, expect, mock, test } from 'bun:test'
import { useMiniAppExternalWindow } from './use-external-window'

const apps = [{ url: 'https://backend.volt.oktaplus.ru:3443/panel?v=3' }]
const printUrl = 'https://backend.volt.oktaplus.ru:3443/printfile/1/a.pdf'

/** Подставная подписка на событие: позволяет выстрелить им из теста. */
const fakeChannel = () => {
  const handlers = new Set<(event: { payload: string }) => void>()
  const stop = mock(() => {})
  const listen = mock(async (handler: (event: { payload: string }) => void) => {
    handlers.add(handler)
    return () => {
      stop()
      handlers.delete(handler)
    }
  })
  const emit = (url: string) =>
    act(() => {
      for (const handler of handlers) {
        handler({ payload: url })
      }
    })
  return { listen, stop, emit }
}

describe('useMiniAppExternalWindow', () => {
  test('адрес мини-аппа уходит в системный браузер ровно один раз', async () => {
    const channel = fakeChannel()
    const open = mock(async () => {})
    renderHook(() => useMiniAppExternalWindow(apps, { listen: channel.listen, open }))
    await act(async () => {})

    channel.emit(printUrl)

    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith(printUrl)
  })

  test('чужое происхождение не открывается', async () => {
    const channel = fakeChannel()
    const open = mock(async () => {})
    renderHook(() => useMiniAppExternalWindow(apps, { listen: channel.listen, open }))
    await act(async () => {})

    channel.emit('https://example.com/printfile/1/a.pdf')

    expect(open).not.toHaveBeenCalled()
  })

  test('пустой реестр не открывает ничего', async () => {
    const channel = fakeChannel()
    const open = mock(async () => {})
    renderHook(() => useMiniAppExternalWindow([], { listen: channel.listen, open }))
    await act(async () => {})

    channel.emit(printUrl)

    expect(open).not.toHaveBeenCalled()
  })

  test('реестр, приехавший с сервера позже, уже учитывается', async () => {
    const channel = fakeChannel()
    const open = mock(async () => {})
    const { rerender } = renderHook(({ list }) => useMiniAppExternalWindow(list, { listen: channel.listen, open }), {
      initialProps: { list: [] as { url: string }[] },
    })
    await act(async () => {})

    rerender({ list: apps })
    channel.emit(printUrl)

    expect(open).toHaveBeenCalledWith(printUrl)
    // Реестр меняется — подписка не пересоздаётся.
    expect(channel.listen).toHaveBeenCalledTimes(1)
  })

  test('подписка снимается при размонтировании', async () => {
    const channel = fakeChannel()
    const open = mock(async () => {})
    const { unmount } = renderHook(() => useMiniAppExternalWindow(apps, { listen: channel.listen, open }))
    await act(async () => {})

    unmount()

    expect(channel.stop).toHaveBeenCalledTimes(1)
    channel.emit(printUrl)
    expect(open).not.toHaveBeenCalled()
  })
})

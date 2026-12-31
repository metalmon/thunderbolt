/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as core from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import type { FolderView } from './folders-store'
import { renderHook } from '@testing-library/react'
import { hasSearchableFolder, useFileSearchFolders, useFileSearchFoldersStore } from './folders-store'

const folder = (over: Partial<FolderView> = {}): FolderView => ({
  label: 'docs',
  name: 'docs',
  path: 'D:\\Работа\\Документы',
  enabled: true,
  documents: null,
  stillIndexed: null,
  updatedAt: null,
  unreadable: [],
  unreachable: null,
  ...over,
})

const idle = { running: false, progress: null, blockedBy: [] }

beforeEach(() => {
  useFileSearchFoldersStore.setState({ folders: [], status: idle })
})

afterEach(() => mock.restore())

describe('опрос раздела', () => {
  /*
   * ⚠⚠ Раздел опрашивался ТОЛЬКО пока идёт наш проход. Это описывало мир, где
   * проходы вело окно. Их забрала служба glossa в рабочем процессе — её работу
   * признак `running` не поднимает, — и человек, открывший раздел, не видел
   * обновления НИКОГДА: правка, вотчер за секунды, переписанный индекс, и
   * неподвижный экран. Нашёл заказчик.
   */
  it('⚠⚠ спрашивает и в покое, не только во время нашего прохода', () => {
    const ticks = spyOn(globalThis, 'setInterval')
    spyOn(core, 'invoke').mockResolvedValue([] as never)
    useFileSearchFoldersStore.setState({ status: idle })

    renderHook(() => useFileSearchFolders())

    const every = ticks.mock.calls.map((call) => call[1])
    expect(every.length).toBeGreaterThan(0)
    expect(every).toContain(5000)
  })

  it('во время прохода спрашивает чаще', () => {
    const ticks = spyOn(globalThis, 'setInterval')
    spyOn(core, 'invoke').mockResolvedValue([] as never)
    useFileSearchFoldersStore.setState({ status: { running: true, progress: null, blockedBy: [] } })

    renderHook(() => useFileSearchFolders())

    expect(ticks.mock.calls.map((call) => call[1])).toContain(700)
  })
})

describe('hasSearchableFolder', () => {
  it('не считает выключенную папку пригодной для поиска', () => {
    expect(hasSearchableFolder([folder({ enabled: false })])).toBe(false)
  })

  it('считает пригодной одну включённую', () => {
    expect(hasSearchableFolder([folder({ enabled: true })])).toBe(true)
  })

  it('без папок поиска нет', () => {
    expect(hasSearchableFolder([])).toBe(false)
  })
})

describe('the store', () => {
  it('на платформе без команд отвечает пустым списком, а не падает', async () => {
    spyOn(core, 'invoke').mockRejectedValue(new Error('Command file_search_folders not found'))

    await useFileSearchFoldersStore.getState().reload()

    expect(useFileSearchFoldersStore.getState().folders).toEqual([])
  })

  it('отсутствие команды — это «сборка без поиска»', async () => {
    spyOn(core, 'invoke').mockRejectedValue(new Error('Command file_search_folders not found'))

    await useFileSearchFoldersStore.getState().reload()

    expect(useFileSearchFoldersStore.getState().available).toBe(false)
    expect(useFileSearchFoldersStore.getState().failure).toBeNull()
  })

  it('обычный отказ команды НЕ выдаётся за отсутствие поиска', async () => {
    spyOn(core, 'invoke').mockRejectedValue(new Error('no folder labelled docs'))

    await useFileSearchFoldersStore.getState().reload()

    expect(useFileSearchFoldersStore.getState().available).toBe(true)
    expect(useFileSearchFoldersStore.getState().failure).toContain('no folder labelled docs')
  })

  it('читает папки и состояние прохода', async () => {
    const rows = [folder({ label: 'Документы', documents: 12 })]
    spyOn(core, 'invoke').mockImplementation(((command: string) =>
      Promise.resolve(command === 'file_search_folders' ? rows : { running: true })) as typeof core.invoke)

    await useFileSearchFoldersStore.getState().reload()

    expect(useFileSearchFoldersStore.getState().folders).toEqual(rows)
    expect(useFileSearchFoldersStore.getState().status.running).toBe(true)
  })

  it('после выключения папки перечитывает список, а не правит его на месте', async () => {
    useFileSearchFoldersStore.setState({ folders: [folder({ label: 'Документы' })] })
    const invoke = spyOn(core, 'invoke').mockImplementation(((command: string) =>
      Promise.resolve(
        command === 'file_search_folders' ? [folder({ label: 'Документы', enabled: false })] : idle,
      )) as typeof core.invoke)

    await useFileSearchFoldersStore.getState().setEnabled('Документы', false)

    expect(invoke).toHaveBeenCalledWith('file_search_set_enabled', { label: 'Документы', enabled: false })
    expect(useFileSearchFoldersStore.getState().folders[0]?.enabled).toBe(false)
  })

  it('отказ добавления доходит до вызвавшего, список не меняется', async () => {
    spyOn(core, 'invoke').mockRejectedValue('overlaps the folder already added: D:\\Работа')

    const refused = useFileSearchFoldersStore.getState().add('D:\\Работа\\Документы')

    expect(refused).rejects.toThrow('D:\\Работа')
    expect(useFileSearchFoldersStore.getState().folders).toEqual([])
  })
})

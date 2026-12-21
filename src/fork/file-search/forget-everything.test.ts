/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import * as core from '@tauri-apps/api/core'
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'

import * as platform from '@/lib/platform'
import { forgetFileSearchEverything } from './forget-everything'

afterEach(() => mock.restore())

describe('forgetFileSearchEverything', () => {
  it('стирает состояние поиска на настольной сборке', async () => {
    spyOn(platform, 'isTauri').mockReturnValue(true)
    const invoke = spyOn(core, 'invoke').mockResolvedValue(undefined)

    await forgetFileSearchEverything()

    expect(invoke).toHaveBeenCalledWith('file_search_forget_everything')
  })

  it('на вебе ПРОПУСКАЕТСЯ, а не падает', async () => {
    // Уборка идёт шагами, и падение здесь стоило бы шума в консоли на каждом
    // веб-выходе ради состояния, которого там не существует.
    spyOn(platform, 'isTauri').mockReturnValue(false)
    const invoke = spyOn(core, 'invoke').mockResolvedValue(undefined)

    await forgetFileSearchEverything()

    expect(invoke).not.toHaveBeenCalled()
  })

  it('НЕ глотает отказ', async () => {
    // ⚠⚠ После выхода страница перезагружается, и список папок читается заново
    // с нативной стороны. Уцелевший каталог человек увидит как свои папки на месте
    // и решит, что «удалить все данные» не сработало вовсе.
    spyOn(platform, 'isTauri').mockReturnValue(true)
    spyOn(core, 'invoke').mockRejectedValue(new Error('индекс занят'))

    expect(forgetFileSearchEverything()).rejects.toThrow('индекс занят')
  })
})

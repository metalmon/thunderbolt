/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { i18n } from '@lingui/core'
import { describe, expect, it } from 'bun:test'
import { forkToolDisplayName } from './tool-display-descriptions'

describe('forkToolDisplayName', () => {
  it('называет каждый инструмент поиска по файлам, а не отдаёт их английскому форматтеру', () => {
    for (const name of ['files_search', 'files_read', 'files_grep', 'files_glob', 'files_find', 'files_source']) {
      expect(forkToolDisplayName(name, i18n)).toBeTruthy()
    }
  })

  it('называет встроенные инструменты, а не отдаёт их английскому форматтеру', () => {
    for (const name of ['read_memory', 'save_memory', 'run_office_script', 'get_current_weather']) {
      expect(forkToolDisplayName(name, i18n)).toBeTruthy()
    }
  })

  it('инструмент, пришедший извне, остаётся на откуп форматтеру', () => {
    expect(forkToolDisplayName('some_mcp_tool', i18n)).toBeUndefined()
  })
})

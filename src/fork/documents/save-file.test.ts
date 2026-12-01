/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { saveFileAs } from './save-file'

let isMobileValue = false
const saved: Array<{ name: string; mimeType: string }> = []

// ⚠ Nothing here stubs a module. `mock.module` is process-wide in bun and is never
// undone, and even CALLING `@/lib/platform` warms its memoized Tauri check — both land
// as failures in unrelated suites later in the run (`download.test.ts` seeing no native
// call, `platform.test.ts` unable to enter Tauri), reading exactly like a code bug. The
// two things these tests need to vary are handed to the save instead.
const fakeDownload = async ({ name, mimeType }: { name: string; mimeType: string }) => {
  saved.push({ name, mimeType })
  return name
}

const deps = () => ({ download: fakeDownload, mobile: () => isMobileValue })

type Picker = (options?: { suggestedName?: string }) => Promise<unknown>
const picker = globalThis as { showSaveFilePicker?: Picker }
const originalPicker = picker.showSaveFilePicker

beforeEach(() => {
  isMobileValue = false
  saved.length = 0
})

afterEach(() => {
  if (originalPicker) {
    picker.showSaveFilePicker = originalPicker
  } else {
    delete picker.showSaveFilePicker
  }
})

describe('saveFileAs', () => {
  it('writes to the file chosen via the native Save As picker when available', async () => {
    const write = mock(async (_data: Blob) => {})
    const close = mock(async () => {})
    const showSaveFilePicker = mock(async () => ({ createWritable: async () => ({ write, close }) }))
    picker.showSaveFilePicker = showSaveFilePicker as unknown as Picker

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, deps())

    expect(showSaveFilePicker).toHaveBeenCalledWith({ suggestedName: 'report.docx' })
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0][0]).toBeInstanceOf(Blob)
    expect(close).toHaveBeenCalledTimes(1)
    expect(saved).toEqual([])
  })

  it('is a no-op when the user cancels the picker', async () => {
    picker.showSaveFilePicker = mock(async () => {
      throw new DOMException('cancelled', 'AbortError')
    }) as unknown as Picker

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, deps())

    expect(saved).toEqual([])
  })

  it('saves through the platform download path when the picker is unavailable', async () => {
    delete picker.showSaveFilePicker

    await saveFileAs(
      {
        name: 'report.docx',
        contents: 'bytes',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      },
      deps(),
    )

    expect(saved).toEqual([
      { name: 'report.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    ])
  })

  it('saves through the platform download path on mobile even when the picker exists', async () => {
    isMobileValue = true
    picker.showSaveFilePicker = mock(async () => ({
      createWritable: async () => ({ write: async () => {}, close: async () => {} }),
    })) as unknown as Picker

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, deps())

    expect(saved).toEqual([{ name: 'report.docx', mimeType: 'text/plain' }])
    expect(picker.showSaveFilePicker).not.toHaveBeenCalled()
  })

  it('saves through the platform download path when the picker fails for any other reason', async () => {
    picker.showSaveFilePicker = mock(async () => {
      throw new Error('no permission for this folder')
    }) as unknown as Picker

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, deps())

    expect(saved).toEqual([{ name: 'report.docx', mimeType: 'text/plain' }])
  })

  it('never proposes a path as the file name', async () => {
    const showSaveFilePicker = mock(async () => ({
      createWritable: async () => ({ write: async () => {}, close: async () => {} }),
    }))
    picker.showSaveFilePicker = showSaveFilePicker as unknown as Picker

    await saveFileAs({ name: '../../etc/passwd.html', contents: 'x', mimeType: 'text/html' }, deps())

    const [[options]] = showSaveFilePicker.mock.calls as unknown as Array<[{ suggestedName: string }]>
    expect(options.suggestedName).not.toContain('/')
    expect(options.suggestedName).not.toContain('..')
  })
})

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import * as platform from '@/lib/platform'

let isMobileValue = false
const saved: Array<{ name: string; mimeType: string }> = []

// ⚠ The real modules are SPREAD IN, and only the one export each test needs is
// overridden.
//
// `mock.module` in bun is process-wide and is never undone, so a stub that lists
// only the exports THIS file needs replaces the module for every other suite in
// the run too — the other 23 exports of `@/lib/platform` (`isTauri`,
// `getPlatform`, `isDesktop`, …) become `undefined` for half the app. That is not
// a visible failure here; it surfaces as dozens of unrelated suites failing
// later in the run, which reads exactly like a code bug.
mock.module('@/lib/platform', () => ({ ...platform, isMobile: () => isMobileValue }))
/** The platform save, handed in rather than stubbed: `mock.module` is process-wide in bun,
 *  and silencing `@/lib/download` here made `download.test.ts` see no native call at all. */
const fakeDownload = async ({ name, mimeType }: { name: string; mimeType: string }) => {
  saved.push({ name, mimeType })
  return name
}

const { saveFileAs } = await import('./save-file')

type Picker = (options?: { suggestedName?: string }) => Promise<unknown>
const picker = globalThis as { showSaveFilePicker?: Picker }
const originalPicker = picker.showSaveFilePicker

beforeEach(() => {
  isMobileValue = false
  saved.length = 0
})

afterEach(() => {
  // ⚠ The flag's life must END with this file, not merely begin with each of its
  // tests. `mock.module` is process-wide and never undone, so `isMobile` stays
  // bound to this variable for every suite that runs afterwards; a `true` left by
  // the last test here makes `isTouchPlatform()` true everywhere, and the failure
  // lands in `lib/platform.test.ts` as if the platform detection were broken.
  // Resetting in `beforeEach` alone cannot help — nothing of this file runs again.
  isMobileValue = false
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

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, fakeDownload)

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

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, fakeDownload)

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
      fakeDownload,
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

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, fakeDownload)

    expect(saved).toEqual([{ name: 'report.docx', mimeType: 'text/plain' }])
    expect(picker.showSaveFilePicker).not.toHaveBeenCalled()
  })

  it('saves through the platform download path when the picker fails for any other reason', async () => {
    picker.showSaveFilePicker = mock(async () => {
      throw new Error('no permission for this folder')
    }) as unknown as Picker

    await saveFileAs({ name: 'report.docx', contents: 'bytes', mimeType: 'text/plain' }, fakeDownload)

    expect(saved).toEqual([{ name: 'report.docx', mimeType: 'text/plain' }])
  })

  it('never proposes a path as the file name', async () => {
    const showSaveFilePicker = mock(async () => ({
      createWritable: async () => ({ write: async () => {}, close: async () => {} }),
    }))
    picker.showSaveFilePicker = showSaveFilePicker as unknown as Picker

    await saveFileAs({ name: '../../etc/passwd.html', contents: 'x', mimeType: 'text/html' }, fakeDownload)

    const [[options]] = showSaveFilePicker.mock.calls as unknown as Array<[{ suggestedName: string }]>
    expect(options.suggestedName).not.toContain('/')
    expect(options.suggestedName).not.toContain('..')
  })
})

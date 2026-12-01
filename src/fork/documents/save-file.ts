/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { downloadFile, type DownloadRequest } from '@/lib/download'
import { isMobile } from '@/lib/platform'

// Minimal shape of the File System Access API's showSaveFilePicker — not yet in
// the TypeScript DOM lib, so we type just what we use.
type SaveFilePicker = (options?: { suggestedName?: string }) => Promise<{
  createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>
}>

/**
 * Saves a file, prompting the user for the location where the platform can.
 *
 * Takes the same request as upstream's `downloadFile`, so a call site swaps one
 * for the other: on the desktop WebView (WebView2) and Chromium browsers the
 * File System Access API opens a native "Save As" dialog; where that API is
 * unavailable — Firefox/Safari and mobile WebViews, where choosing a folder
 * isn't the norm — the request goes to `downloadFile` unchanged. Cancelling the
 * picker is a no-op; any other picker failure falls back to the same save, so
 * the file is still written.
 *
 * ⚠ The fallback must NOT be an `<a download>` click: in the Tauri webview that
 * resolves to nothing at all — no error, no file — which is the whole reason
 * upstream centralised saving (see the header of `src/lib/download.ts`). A
 * picker-less desktop silently saved nothing until this went through it.
 *
 * @param request - The file to save: name, contents and content type.
 */
export const saveFileAs = async (request: DownloadRequest): Promise<void> => {
  const picker = (globalThis as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  if (picker && !isMobile()) {
    try {
      const handle = await picker({ suggestedName: request.name })
      const writable = await handle.createWritable()
      await writable.write(new Blob([request.contents], { type: request.mimeType }))
      await writable.close()
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return
      }
    }
  }
  await downloadFile(request)
}

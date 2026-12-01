/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { downloadFile } from '@/lib/download'
import { isMobile } from '@/lib/platform'

// Minimal shape of the File System Access API's showSaveFilePicker — not yet in
// the TypeScript DOM lib, so we type just what we use.
type SaveFilePicker = (options?: { suggestedName?: string }) => Promise<{
  createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>
}>

/**
 * Saves a blob-URL to disk, prompting the user for a location where possible.
 *
 * On the desktop WebView (WebView2) and Chromium browsers the File System
 * Access API (`showSaveFilePicker`) opens a native "Save As" dialog. Where that
 * API is unavailable — Firefox/Safari and mobile WebViews, where choosing a
 * folder isn't the norm — the file goes to upstream's `downloadFile`, which
 * saves where each platform can actually show it. Cancelling the picker is a
 * no-op; any other picker failure falls back to the same save, so the file is
 * still written.
 *
 * ⚠ The fallback must NOT be an `<a download>` click: in the Tauri webview that
 * resolves to nothing at all — no error, no file — which is the whole reason
 * upstream centralised saving (see the header of `src/lib/download.ts`). A
 * picker-less desktop silently saved nothing until this went through it.
 *
 * @param blobUrl - Object URL holding the bytes to save.
 * @param fileName - Suggested file name, extension included.
 * @param mimeType - Content type recorded for the saved file.
 */
export const saveBlobUrl = async (
  blobUrl: string,
  fileName: string,
  mimeType = 'application/octet-stream',
): Promise<void> => {
  const picker = (globalThis as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  if (picker && !isMobile()) {
    try {
      const handle = await picker({ suggestedName: fileName })
      const blob = await fetch(blobUrl).then((res) => res.blob())
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return
      }
    }
  }
  const contents = new Uint8Array(await fetch(blobUrl).then((res) => res.arrayBuffer()))
  await downloadFile({ name: fileName, contents, mimeType })
}

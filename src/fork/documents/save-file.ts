/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { downloadFile, type DownloadRequest } from '@/lib/download'
import { isMobile } from '@/lib/platform'
import { safeFileNameString } from '@/lib/safe-file-name'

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
 * ⚠ The picker path is the PLATFORM's write, not ours, so the internet mark
 * `save_to_downloads` applies (Zone.Identifier, which makes Word open a document
 * in Protected View) is the webview's to apply here. Chromium quarantines files
 * written through the File System Access API; whether WebView2 does has not been
 * measured on the stand. The fallback carries the mark either way, because it is
 * upstream's own write. The user picks the destination in the OS dialog, so the
 * webview gains no path grant of its own — the name below is only a suggestion,
 * and it still goes through `safeFileNameString` so a title can never propose a
 * path.
 *
 * @param request - The file to save: name, contents and content type.
 * @param deps - The platform save and the touch-platform check, injectable for tests:
 *   `mock.module` is process-wide in bun, so stubbing either module here would silence
 *   the real one for every suite that runs afterwards — and merely CALLING the real
 *   platform module warms its memoized Tauri check, which `platform.test.ts` then
 *   cannot change.
 */
export type SaveDeps = {
  /** The platform save to fall back to. */
  download?: (request: DownloadRequest) => Promise<string>
  /** Whether this is a touch platform, where choosing a folder is not the norm. */
  mobile?: () => boolean
}

export const saveFileAs = async (
  request: DownloadRequest,
  { download = downloadFile, mobile = isMobile }: SaveDeps = {},
): Promise<void> => {
  const picker = (globalThis as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker
  if (picker && !mobile()) {
    try {
      const handle = await picker({ suggestedName: safeFileNameString(request.name) })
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
  await download(request)
}

/**
 * The same save, for a caller that already holds an object URL.
 *
 * @param blobUrl - Object URL holding the bytes to save.
 * @param fileName - Suggested file name, extension included.
 * @param mimeType - Content type recorded for the saved file.
 */
export const saveBlobUrl = async (
  blobUrl: string,
  fileName: string,
  mimeType = 'application/octet-stream',
  deps: SaveDeps = {},
): Promise<void> => {
  const blob = await fetch(blobUrl).then((res) => res.blob())
  const contents = new Uint8Array(await blob.arrayBuffer())
  await saveFileAs({ name: fileName, contents, mimeType }, deps)
}

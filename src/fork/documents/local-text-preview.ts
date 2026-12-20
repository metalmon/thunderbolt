/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import type { ComponentType } from 'react'

import { retryableLazy } from '@/content-view/retryable-lazy'
import { importWhenReachable } from '@/lib/import-when-reachable'

export type LocalTextPreviewProps = { localFileId: string; fileName: string }

const markdownModule = importWhenReachable(() => import('./local-markdown-viewer'))
const htmlModule = importWhenReachable(() => import('./local-html-viewer'))

const markdownViewer = retryableLazy<LocalTextPreviewProps>(async () => ({
  default: (await markdownModule()).LocalMarkdownSidebarViewer,
}))

const htmlViewer = retryableLazy<LocalTextPreviewProps>(async () => ({
  default: (await htmlModule()).LocalHtmlSidebarViewer,
}))

/**
 * The file's last extension, lower-cased, or `null` when it has none.
 *
 * ⚠ The LAST extension, never a substring of the name: `а.html.exe` is an executable
 * that merely mentions html, and `htmlом` is a word. A dotfile (`.md`) has no basename
 * and is not treated as an extension either.
 */
const extensionOf = (fileName: string): string | null => {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1).toLowerCase() : null
}

/**
 * The fork's viewer for a text document the side panel could not open before, or `null`
 * to leave the file to whatever handled it.
 *
 * ⚠ Deliberately NOT routed through `getFileType` (`src/widgets/document-result/
 * file-type.ts`): that function answers upstream's question — which of ITS viewers takes
 * the file — and returns `unsupported` for both of these. Teaching it two new types
 * would be an invasive edit that then has to survive every sync; the decision about our
 * own viewers belongs to our own module.
 */
export const localTextPreviewFor = (fileName: string): ComponentType<LocalTextPreviewProps> | null => {
  switch (extensionOf(fileName)) {
    case 'md':
    case 'markdown':
      return markdownViewer()
    case 'html':
    case 'htm':
      return htmlViewer()
    default:
      return null
  }
}

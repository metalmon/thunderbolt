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
const plainModule = importWhenReachable(() => import('./local-plain-viewer'))

const markdownViewer = retryableLazy<LocalTextPreviewProps>(async () => ({
  default: (await markdownModule()).LocalMarkdownSidebarViewer,
}))

const htmlViewer = retryableLazy<LocalTextPreviewProps>(async () => ({
  default: (await htmlModule()).LocalHtmlSidebarViewer,
}))

const plainViewer = retryableLazy<LocalTextPreviewProps>(async () => ({
  default: (await plainModule()).LocalPlainTextSidebarViewer,
}))

/**
 * Extensions whose content is plain text and which upstream has no viewer for.
 *
 * ⚠ Every one of these used to open as a BROKEN PDF — the fallback hands anything
 * unsupported to the PDF viewer. That was tolerable while such a file could only arrive
 * as an attachment somebody chose; it stopped being tolerable when a citation on a found
 * document started opening the preview, because `.txt` and `.json` are ordinary contents
 * of the folders people open for search.
 */
const plainTextExtensions = new Set(['txt', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml', 'ini'])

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
  const extension = extensionOf(fileName)
  switch (extension) {
    case 'md':
    case 'markdown':
      return markdownViewer()
    case 'html':
    case 'htm':
      return htmlViewer()
    default:
      return extension && plainTextExtensions.has(extension) ? plainViewer() : null
  }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { useLingui } from '@lingui/react/macro'
import { Loader2 } from 'lucide-react'

import { MemoizedMarkdown } from '@/components/chat/memoized-markdown'
import { DocumentPreviewFrame } from '@/widgets/document-result/document-preview-frame'
import { useLocalDocumentBlob } from '@/widgets/document-result/use-document-blob'

import { useDecodedText } from './use-decoded-text'

/**
 * Render a `.md` file's text with the chat's own markdown component.
 *
 * ⚠ `MemoizedMarkdown` rather than a bare `<ReactMarkdown>` on purpose, and the reason
 * is not reuse. What blocks a remote image in this app is NOT the library but
 * `markdownImageComponents` (`components/chat/markdown-image.tsx`), which replaces every
 * `img` with its alt text and which `MemoizedMarkdown` merges in unconditionally. A bare
 * renderer would fetch `![](https://…)` — opening a document would announce the reader to
 * a third-party server. `javascript:` hrefs are separately handled by the library's
 * `urlTransform` and by `SafeLink`.
 *
 * ⚠ `rehype-raw` must never be added anywhere in `src/`: without it the markdown
 * renderer escapes raw HTML, and with it a `.md` file could run arbitrary markup in the
 * app's own origin. The invariant has its own test.
 */
export const ForeignMarkdownPreview = ({ blob, id, fileName: filename }: { blob: Blob; id: string; fileName: string }) => {
  const { t } = useLingui()
  // ⚠ No charset passed: declaring one here would pin every `.md` to UTF-8 and defeat
  // the cp1251 fallback the decoder exists for — a Russian note saved from Notepad would
  // render as mojibake. The resolver reads the bytes instead.
  const decoded = useDecodedText(blob)
  if (decoded.status === 'loading') {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }
  if (decoded.status === 'error') {
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        {t`Couldn't read "${filename}".`}
      </p>
    )
  }
  return (
    <div className="flex-1 overflow-auto px-4 py-3">
      <MemoizedMarkdown content={decoded.text} id={id} />
    </div>
  )
}

/** Preview a Markdown file from this device's attachment store. */
export const LocalMarkdownSidebarViewer = ({ localFileId, fileName }: { localFileId: string; fileName: string }) => {
  const state = useLocalDocumentBlob(localFileId, 'unsupported')
  return (
    <DocumentPreviewFrame fileName={fileName} state={state}>
      {({ blob }) => <ForeignMarkdownPreview blob={blob} id={localFileId} fileName={fileName} />}
    </DocumentPreviewFrame>
  )
}

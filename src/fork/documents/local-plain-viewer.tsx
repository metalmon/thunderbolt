/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { useLingui } from '@lingui/react/macro'
import { Loader2 } from 'lucide-react'

import { DocumentPreviewFrame } from '@/widgets/document-result/document-preview-frame'
import { useLocalDocumentBlob } from '@/widgets/document-result/use-document-blob'

import { useDecodedText } from './use-decoded-text'

/**
 * Show a plain-text file as it is.
 *
 * ⚠ Not through the markdown renderer, even though the shell is the same. A `.txt` is
 * not markdown: a line beginning `# ` is a comment or a number sign, `*` is a bullet a
 * human typed, and an underscore in a path is an underscore. Rendering it as markdown
 * loses characters out of a document people are reading to check an answer against.
 *
 * ⚠ No `dangerouslySetInnerHTML` and no linkification: the text comes out of a file
 * the app did not write, and `<pre>` with a text child is the one rendering that cannot
 * turn a document's content into markup.
 */
export const ForeignPlainTextPreview = ({ blob, fileName: filename }: { blob: Blob; fileName: string }) => {
  const { t } = useLingui()
  // No charset: the resolver reads the bytes, so a note saved from Notepad in cp1251
  // still renders — the same reason the markdown viewer passes none.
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
      <pre className="whitespace-pre-wrap break-words font-mono text-[length:var(--font-size-xs)] text-foreground">
        {decoded.text}
      </pre>
    </div>
  )
}

/** Preview a plain-text file from this device's attachment store. */
export const LocalPlainTextSidebarViewer = ({ localFileId, fileName }: { localFileId: string; fileName: string }) => {
  const state = useLocalDocumentBlob(localFileId, 'unsupported')
  return (
    <DocumentPreviewFrame fileName={fileName} state={state}>
      {({ blob }) => <ForeignPlainTextPreview blob={blob} fileName={fileName} />}
    </DocumentPreviewFrame>
  )
}

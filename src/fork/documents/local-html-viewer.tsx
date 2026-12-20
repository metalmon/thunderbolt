/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { useLingui } from '@lingui/react/macro'
import { Loader2 } from 'lucide-react'

import { SandboxedHtmlFrame } from '@/components/artifact/sandboxed-html-frame'
import { DocumentPreviewFrame } from '@/widgets/document-result/document-preview-frame'
import { useLocalDocumentBlob } from '@/widgets/document-result/use-document-blob'

import { stripSelfNavigation } from './foreign-html'
import { foreignScriptsAllowed } from './foreign-scripts-allowed'
import { useDecodedText } from './use-decoded-text'

/**
 * The frame props a FOREIGN document gets — the security decision of this viewer, kept
 * as a plain function so it is asserted directly rather than inferred from a render.
 *
 * `harness: false` is the whole point: the document gets the CSP and the theme
 * (`wrapArtifactPreviewHtml`) and nothing else, so the harness and the canvas bridge are
 * absent from the frame ENTIRELY — not present-but-inert because an artifact id failed to
 * match. `allowScripts` stays independent, and is on everywhere the engine can attribute
 * IPC to a frame (see `foreignScriptsAllowed`): a page the user opens should render as a
 * page, exactly as it does for upstream.
 */
export const foreignFrameProps = (text: string, scriptsAllowed: boolean = foreignScriptsAllowed()) => ({
  html: stripSelfNavigation(text),
  harness: false,
  allowScripts: scriptsAllowed,
})

/** Render a `.html` file's text in the artifact sandbox, with no harness and no bridge. */
export const ForeignHtmlPreview = ({ blob, fileName: filename }: { blob: Blob; fileName: string }) => {
  const { t } = useLingui()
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
  // No `onBridgeMessage`, no artifact id: there is no channel to this document, by
  // absence. A fixed-height frame with its own scrolling — the `sandbox` attribute gives
  // the frame an opaque origin, so the parent cannot read its height to size itself.
  return <SandboxedHtmlFrame {...foreignFrameProps(decoded.text)} title={filename} className="h-full w-full flex-1" />
}

/** Preview an HTML file from this device's attachment store. */
export const LocalHtmlSidebarViewer = ({ localFileId, fileName }: { localFileId: string; fileName: string }) => {
  const state = useLocalDocumentBlob(localFileId, 'unsupported')
  return (
    <DocumentPreviewFrame fileName={fileName} state={state}>
      {({ blob }) => <ForeignHtmlPreview blob={blob} fileName={fileName} />}
    </DocumentPreviewFrame>
  )
}

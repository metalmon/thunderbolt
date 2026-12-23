/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

import { FileCard } from '@/components/chat/file-card'
import { FileChip } from '@/fork/documents/file-chip'
import { rememberDeliveredRef } from '@/fork/citations/file-search-sources'
import { Button } from '@/components/ui/button'
import { useSideview } from '@/content-view/context'
import { getAttachment } from '@/lib/file-blob-storage'
import { buildDocumentSideviewId } from '@/types/citation'
import { Download } from 'lucide-react'
import { useLingui } from '@lingui/react/macro'
import { useCallback } from 'react'
import { isDeliveredFilesOutput, type DeliveredFileRef, type DeliveredFilesOutput } from './outbound-resource-blob'

type DeliveredFileCardProps = {
  output: unknown
}

const downloadRef = async (ref: DeliveredFileRef): Promise<void> => {
  const stored = await getAttachment(ref.localFileId)
  const blob = stored?.blob
  if (!blob) {
    return
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = ref.filename
  // The anchor MUST be in the DOM for a programmatic `.click()` to trigger a save in
  // Tauri's WebView (a detached anchor silently no-ops there), and the object URL is
  // revoked on the next macrotask — revoking synchronously cancels the download before
  // the webview streams the blob to disk. Mirrors lib/export-download.ts#downloadJson.
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/**
 * Preview/download UI for ACP `deliver_file` (and any tool_call_update that
 * carried standard `resource`+`blob` content). Opens the existing local-file
 * sideview for PDF/DOCX preview.
 */
export const DeliveredFileCard = ({ output }: DeliveredFileCardProps) => {
  const { showSideview } = useSideview()
  if (!isDeliveredFilesOutput(output)) {
    return null
  }
  return <DeliveredFilesList files={output.deliveredFiles} showLabel={!!output.text} showSideview={showSideview} />
}

/**
 * Render a set of delivered files as one wrapping row. Used to merge files that
 * arrived across several consecutive `deliver_file` tool calls into a single row
 * (see assistant-message) instead of a card per call stacked vertically.
 */
export const DeliveredFilesGroup = ({ files }: { files: DeliveredFileRef[] }) => {
  const { showSideview } = useSideview()
  if (files.length === 0) {
    return null
  }
  return <DeliveredFilesList files={files} showLabel showSideview={showSideview} />
}

type ListProps = {
  files: DeliveredFileRef[]
  showLabel: boolean
  showSideview: (sideviewType: string | null, sideviewId: string | null) => void
}

const DeliveredFilesList = ({ files, showLabel, showSideview }: ListProps) => {
  const { t } = useLingui()
  // ⚠ Адрес найденного документа — в отрисовке, и повесить его больше не на что:
  // «Скачать» в меню чипа читает соответствие ДО всякого щелчка, а после
  // перезагрузки страницы доставка заново не исполняется. Запись идемпотентна и
  // кладёт только адрес, без содержимого и без состояния; для чужого ref-а — ничего.
  files.forEach(rememberDeliveredRef)
  const open = useCallback(
    (ref: DeliveredFileRef) => {
      showSideview('local-file', buildDocumentSideviewId({ fileId: ref.localFileId, fileName: ref.filename }))
    },
    [showSideview],
  )

  // Documents render as full-width chips (matching the canvas chip); images keep
  // their viewable thumbnails in a wrapping row.
  const images = files.filter((ref) => ref.mimeType.startsWith('image/'))
  const documents = files.filter((ref) => !ref.mimeType.startsWith('image/'))

  return (
    <div className="my-2 flex flex-col gap-2">
      {showLabel ? <p className="text-sm text-muted-foreground">{t`Delivered`}</p> : null}
      {documents.map((ref) => (
        <FileChip
          key={ref.localFileId}
          localFileId={ref.localFileId}
          filename={ref.filename}
          mimeType={ref.mimeType}
          onOpen={() => open(ref)}
        />
      ))}
      {images.length > 0 ? (
        <div className="flex flex-wrap gap-3">
          {images.map((ref) => (
            <div key={ref.localFileId} className="flex flex-col items-start gap-1">
              <FileCard
                localFileId={ref.localFileId}
                filename={ref.filename}
                mimeType={ref.mimeType}
                onOpen={() => open(ref)}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2"
                onClick={() => void downloadRef(ref)}
                aria-label={t`Download ${ref.filename}`}
              >
                <Download className="size-3.5" aria-hidden />
                {t`Download`}
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export type { DeliveredFilesOutput }

/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * У найденного документа, которого просмотрщик открыть не может, панель показывает
 * ЕГО ТЕКСТ ИЗ ИНДЕКСА — тот самый, по которому документ и нашёлся.
 *
 * Так закрыты `.doc`, `.xls`, `.ppt` и всё прочее, что до сих пор получало
 * «предпросмотр недоступен». glossa читает старые офисные форматы через
 * `office_oxide` (`extract/office.rs:14-25`), то есть вход у этого уже наполнен.
 *
 * ⚠ Почему не конвертация в PDF — решено и не пересматривается: у glossa ровно одно
 * преобразование (`convert/docx_pdf.rs`), для `.doc` его нет вовсе, а качество
 * измерено и плохо — текстовый слой портится, `neutral` выходит как `neutaal`.
 *
 * ⚠ Решение принимается ПОСЛЕ загрузки байтов, как и у `./foreign-preview.tsx`: до
 * них известно только имя, а по имени `.doc` в 114 случаях из 221 оказывается OOXML
 * (измерение glossa) — то есть документом, который просмотрщик откроет как надо.
 *
 * Замысел: docs/superpowers/specs/2026-12-23-found-documents-have-one-authority-design.md,
 * раздел 7.6, приёмка 13 и 14.
 */

import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { FileType2, Loader2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

import { PreviewNotice } from '@/components/preview-notice'
import { DocumentPreviewFrame } from '@/widgets/document-result/document-preview-frame'
import type { DocumentBlobState } from '@/widgets/document-result/use-document-blob'

import { documentHasNoIndexedText, foundDocumentPath, loadFoundDocumentText } from './found-document-paths'
import { PlainTextBody } from './local-plain-viewer'

/**
 * Подпись, без которой отсутствие таблиц, картинок и вёрстки прочтут как потерю.
 *
 * ⚠ Только название и действие. Почему вёрстки нет и откуда берётся текст —
 * написано выше, у кода, а не на экране.
 */
export const onlyTheDocumentsText = msg`The document's text only`
export const downloadItForTheLayout = msg`Download it to open it with its layout.`

/**
 * Адрес документа, чей текст надо показать вместо «предпросмотр недоступен», или
 * `null` — тогда показывает тот, кто показывал.
 *
 * Три условия, и каждое отсекает свой случай:
 *
 * - байты загружены — иначе снифнутого типа ещё нет;
 * - просмотрщика для этого типа НЕТ (`unsupported`) и это не картинка — у картинки
 *   тип тоже `unsupported`, а показывает её панель сама, и текста у неё не бывает;
 * - адрес в соответствии ЕСТЬ. ⚠ Это и есть приёмка 14: текст берётся из индекса, а
 *   у вложения индекса нет — значит вложению текста взять неоткуда, и выдумывать
 *   его здесь нечем. Поведение вложения остаётся прежним.
 */
export const indexedTextAddressFor = (state: DocumentBlobState, localFileId: string): string | null => {
  if (state.status !== 'ready' || state.previewKind !== 'unsupported' || state.blob.type.startsWith('image/')) {
    return null
  }
  return foundDocumentPath(localFileId) ?? null
}

type FoundDocumentTextPreviewProps = {
  documentPath: string
  fileName: string
  state: DocumentBlobState
  /** Подменяется тестом; в продукте — настоящий вызов индекса. */
  readText?: (documentPath: string) => Promise<string>
}

/**
 * Текст найденного документа в панели.
 *
 * ⚠ Рамка та же, что у всех просмотров (`DocumentPreviewFrame`), и это не
 * косметика: в ней живёт «Скачать», а оно обязано остаться и отдавать ПОДЛИННИК.
 * Байты для него уже загружены — они же дали снифнутый тип, — так что текст идёт
 * рядом с ними, а не вместо них.
 */
export const FoundDocumentTextPreview = ({
  documentPath,
  fileName,
  state,
  readText = loadFoundDocumentText,
}: FoundDocumentTextPreviewProps) => {
  // Загрузка из индекса — внешний вызов с отменой, то есть ровно то, для чего
  // эффект и существует. Ключ — адрес документа: сменился документ, пошёл новый
  // запрос, а ответ прежнего отбрасывается.
  const [text, setText] = useState<{ value: string } | { error: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    setText(null)
    readText(documentPath).then(
      (value) => {
        if (!cancelled) {
          setText({ value })
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setText({ error: error instanceof Error ? error.message : i18n._(documentHasNoIndexedText) })
        }
      },
    )
    return () => {
      cancelled = true
    }
    // `readText` читается один раз на адрес: это вызов, а не данные.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentPath])

  return (
    <DocumentPreviewFrame fileName={fileName} state={state}>
      {() => {
        if (!text) {
          return (
            <div className="flex flex-1 items-center justify-center">
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            </div>
          )
        }
        if ('error' in text) {
          return (
            <PreviewNotice icon={FileType2} title={text.error}>
              {i18n._(downloadItForTheLayout)}
            </PreviewNotice>
          )
        }
        // Пустой ответ — это НЕ текст. Пустая панель прочиталась бы как сломанный
        // документ, а сказать здесь есть что: текста у него в индексе нет.
        if (text.value.trim() === '') {
          return (
            <PreviewNotice icon={FileType2} title={i18n._(documentHasNoIndexedText)}>
              {i18n._(downloadItForTheLayout)}
            </PreviewNotice>
          )
        }
        return (
          <>
            <p className="shrink-0 border-b border-border px-4 py-2 text-[length:var(--font-size-xs)] text-muted-foreground">
              {i18n._(onlyTheDocumentsText)} {i18n._(downloadItForTheLayout)}
            </p>
            <PlainTextBody text={text.value} />
          </>
        )
      }}
    </DocumentPreviewFrame>
  )
}

/**
 * Что показать вместо апстримного просмотра, или `null` — тогда показывает он.
 * Единственный шов этой поставки в апстримном файле.
 */
export const indexedTextPreviewFor = (
  state: DocumentBlobState,
  localFileId: string,
  fileName: string,
): ReactNode | null => {
  const documentPath = indexedTextAddressFor(state, localFileId)
  return documentPath ? (
    <FoundDocumentTextPreview documentPath={documentPath} fileName={fileName} state={state} />
  ) : null
}

/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * То, что апстримный просмотрщик документа показать не умеет, а снифнутый тип
 * назвал: текст (RTF) и документ под паролем.
 *
 * ⚠ Решение принимается ПОСЛЕ загрузки байтов — иначе снифнутого типа ещё нет, а
 * второго пути получения байтов ради раннего ответа заводить нельзя (антицель
 * раздела 4 замысла). Поэтому это не выбор компонента в `sideview.tsx`, где выбор
 * делается по имени, а ветвь внутри уже загруженного просмотра.
 */

import { i18n } from '@lingui/core'
import { FileLock } from 'lucide-react'
import type { ReactNode } from 'react'

import { PreviewNotice } from '@/components/preview-notice'

import { ForeignPlainTextPreview } from './local-plain-viewer'
import { documentIsPasswordProtected, openProtectedDocumentInItsApp, type PreviewKind } from './sniffed-preview-kind'

/**
 * Что показать вместо апстримного просмотра, или `null` — тогда показывает он.
 *
 * ⚠ `i18n` — синглтон, а не `useLingui()`: это не компонент. Вызывающий
 * (`DocumentPreview`) на контекст Lingui подписан, так что смена языка его
 * перерисовывает и сообщение пересчитывается.
 */
export const foreignPreviewFor = (kind: PreviewKind, blob: Blob, fileName: string): ReactNode | null => {
  if (kind === 'protected') {
    return (
      <PreviewNotice icon={FileLock} title={i18n._(documentIsPasswordProtected)}>
        {i18n._(openProtectedDocumentInItsApp)}
      </PreviewNotice>
    )
  }
  // Имя остаётся тем, что видит человек: подпись берёт его с диска, даже когда
  // расширение врёт.
  return kind === 'text' ? <ForeignPlainTextPreview blob={blob} fileName={fileName} /> : null
}

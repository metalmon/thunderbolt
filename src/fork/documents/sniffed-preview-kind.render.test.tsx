/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Приёмка 10, 11 и 12 замысла
 * `docs/superpowers/specs/2026-12-23-found-documents-have-one-authority-design.md`
 * — на собранной панели, а не на одной функции: расхождение имени и содержимого
 * видно только там, где имя уже выбрало ветвь.
 *
 * ⚠ Тест в этой области трижды закреплял дефект вместо того, чтобы его ловить,
 * поэтому каждое утверждение сравнивает с КОНКРЕТНЫМ сообщением, а не с «что-то
 * показалось».
 */

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { i18n } from '@lingui/core'

import { ContentViewProvider } from '@/content-view/context'
import * as attachmentStorage from '@/lib/file-blob-storage'
import { stubAppServer } from '@/test-utils/app-server'
import { getClock } from '@/testing-library'
import { LocalPdfSidebarViewer } from '@/widgets/document-result/pdf-sidebar-viewer'

import { documentIsPasswordProtected, openProtectedDocumentInItsApp } from './sniffed-preview-kind'

const tick = () => act(async () => void (await getClock().tickAsync(20)))

/** Отказ, который апстрим показывает на документе, чьи байты не оказались архивом. */
const damagedRefusal = 'It may be damaged. Download the file to open it in a word processor.'

/** Имя на диске врёт про содержимое — именно так выгружают документы чужие системы. */
const fileName = 'договор.docx'

const openDelivered = async (blob: Blob) => {
  spyOn(attachmentStorage, 'getAttachment').mockResolvedValue({
    id: 'found-1',
    filename: fileName,
    mimeType: blob.type,
    size: blob.size,
    createdAt: 0,
    blob,
  })
  render(
    <ContentViewProvider trackEvent={mock()}>
      <LocalPdfSidebarViewer localFileId="found-1" fileName={fileName} />
    </ContentViewProvider>,
  )
  for (let i = 0; i < 6; i++) {
    await tick()
  }
}

beforeEach(() => {
  stubAppServer()
})

afterEach(() => {
  cleanup()
  mock.restore()
})

describe('просмотрщик выбирает снифнутый тип, а не расширение', () => {
  // Приёмка 10.
  test('PDF под именем .docx открывается как PDF', async () => {
    await openDelivered(new Blob([new TextEncoder().encode('%PDF-1.7\n')], { type: 'application/pdf' }))

    expect(document.querySelector('.react-pdf__Document')).not.toBeNull()
    expect(screen.queryByText(damagedRefusal)).toBeNull()
  })

  // Приёмка 11. Защищённый паролем `.docx` — контейнер OLE, а не zip: он исправен,
  // и «возможно, повреждён» про него прямая неправда.
  test('защищённый паролем .docx говорит про пароль, а не про повреждение', async () => {
    await openDelivered(
      new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])], {
        type: 'application/x-ole-storage',
      }),
    )

    expect(screen.getByText(i18n._(documentIsPasswordProtected))).toBeInTheDocument()
    expect(screen.getByText(i18n._(openProtectedDocumentInItsApp))).toBeInTheDocument()
    expect(screen.queryByText(damagedRefusal)).toBeNull()
  })

  // Приёмка 12.
  test('RTF под именем .docx открывается как текст', async () => {
    await openDelivered(new Blob([String.raw`{\rtf1\ansi RTF-DELIVERED-TEXT}`], { type: 'application/rtf' }))

    expect(screen.getByText(/RTF-DELIVERED-TEXT/)).toBeInTheDocument()
    expect(screen.queryByText(damagedRefusal)).toBeNull()
  })

  // Требование 1: врёт расширение, а не документ. Подпись панели и «Скачать» остаются
  // на имени с диска при любой ветви выше.
  test('заголовок панели остаётся именем с диска', async () => {
    await openDelivered(new Blob([String.raw`{\rtf1\ansi NAME-KEPT}`], { type: 'application/rtf' }))

    // ⚠ Вместе с признаком того, что ветвь форка ДЕЙСТВИТЕЛЬНО выбрана: без этого
    // утверждение проходит и на апстримном отказе, где имя тоже на месте.
    expect(document.querySelector('pre')?.textContent).toContain('NAME-KEPT')
    expect(screen.getByText(fileName)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download' })).toBeEnabled()
  })

  // ⚠ Вложения ходят через тот же просмотр, и тип им кладёт тот, кто вложил файл.
  // Пустой тип обязан означать «решает имя», иначе каждое вложение без типа
  // перестало бы разбираться — ветвь docx просто не выбралась бы.
  test('вложение без снифнутого типа по-прежнему разбирается по имени', async () => {
    await openDelivered(new Blob([new Uint8Array([0x00, 0x01, 0x02, 0x03])]))

    expect(screen.getByText(damagedRefusal)).toBeInTheDocument()
  })
})

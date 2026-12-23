/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Приёмка 13 и 14 замысла
 * `docs/superpowers/specs/2026-12-23-found-documents-have-one-authority-design.md`.
 *
 * ⚠ Тест в этой области ЧЕТЫРЕЖДЫ закреплял дефект вместо того, чтобы его ловить —
 * последний раз в поставке A, где проверка отказа сравнивала с «непустым текстом
 * ошибки» и зеленела при снятом затворе. Поэтому здесь каждое утверждение сравнивает
 * с КОНКРЕТНЫМ: с тем признаком, с тем сообщением, с тем текстом.
 */

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { i18n } from '@lingui/core'

import { ContentViewProvider } from '@/content-view/context'
import * as platform from '@/lib/platform'
import { stubAppServer } from '@/test-utils/app-server'
import { getClock } from '@/testing-library'
import { LocalPdfSidebarViewer } from '@/widgets/document-result/pdf-sidebar-viewer'
import type { DocumentBlobState } from '@/widgets/document-result/use-document-blob'

import type { PreviewKind } from './sniffed-preview-kind'
import * as foundDocuments from './found-document-paths'
import {
  documentHasNoIndexedText,
  documentIsOnAnotherDevice,
  documentIsUnreadable,
  forgetFoundDocuments,
  loadFoundDocumentText,
  rememberFoundDocument,
} from './found-document-paths'
import {
  downloadItForTheLayout,
  FoundDocumentTextPreview,
  indexedTextAddressFor,
  onlyTheDocumentsText,
} from './found-document-text'

const tick = () => act(async () => void (await getClock().tickAsync(20)))

const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await tick()
  }
}

/** Старый `.doc`: контейнер OLE, который ни один просмотрщик панели не откроет. */
const oleBytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

const readyWith = (blob: Blob, previewKind: PreviewKind): DocumentBlobState => ({
  status: 'ready',
  blob,
  blobUrl: 'blob:found',
  snapshot: null,
  previewKind,
})

const readyDoc = () => readyWith(new Blob([oleBytes], { type: 'application/x-ole-storage' }), 'unsupported')

beforeEach(() => {
  forgetFoundDocuments()
  stubAppServer()
})

afterEach(() => {
  cleanup()
  mock.restore()
})

describe('кому панель показывает текст из индекса', () => {
  test('найденному документу без просмотрщика — да, по его адресу', () => {
    rememberFoundDocument('found-1', 'Договоры/протокол.doc')

    expect(indexedTextAddressFor(readyDoc(), 'found-1')).toBe('Договоры/протокол.doc')
  })

  // ⚠⚠ Приёмка 14. Текст берётся из индекса, а у вложения индекса НЕТ: адреса в
  // соответствии нет — значит и текста взять неоткуда. Утверждение краснеет, если
  // убрать опору на соответствие и показывать текст по одному лишь типу.
  test('вложению без адреса — нет: текста ему взять неоткуда, и выдумывать его нечем', () => {
    expect(indexedTextAddressFor(readyDoc(), 'attachment-1')).toBeNull()
  })

  // Краснеет, если снять проверку типа: поставка B открывает такой документ как
  // docx, и подменять её текстом значило бы её отменить.
  test('документу, который просмотрщик откроет, — нет, даже если адрес известен', () => {
    rememberFoundDocument('found-1', 'Договоры/протокол.doc')
    const asOoxml = readyWith(new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])]), 'docx')

    expect(indexedTextAddressFor(asOoxml, 'found-1')).toBeNull()
  })

  // ⚠ У картинки снифнутый тип тоже `unsupported`, а показывает её панель сама.
  // Краснеет, если убрать проверку на `image/`: найденный скриншот открылся бы
  // текстом вместо картинки.
  test('найденной картинке — нет: её панель показывает сама', () => {
    rememberFoundDocument('found-png', 'Снимки/экран.png')
    const asImage = readyWith(new Blob([new Uint8Array([0x89, 0x50])], { type: 'image/png' }), 'unsupported')

    expect(indexedTextAddressFor(asImage, 'found-png')).toBeNull()
  })

  test('пока байты не загружены — нет: снифнутого типа ещё нет', () => {
    rememberFoundDocument('found-1', 'Договоры/протокол.doc')

    expect(indexedTextAddressFor({ status: 'loading' }, 'found-1')).toBeNull()
  })
})

describe('как панель просит текст', () => {
  // ⚠⚠ Главное утверждение поставки: признак `forPreview`. Без него тот же вызов
  // отдаёт обвязку, написанную для модели, — заголовок с ПОЛНЫМ путём документа,
  // подвал «prev/next» и оговорку «позови files_index». Краснеет от `forPreview:
  // false` ровно так же, как от его отсутствия.
  test('тем же вызовом, но с признаком «для предпросмотра», и без страниц картинками', async () => {
    spyOn(platform, 'isTauriDesktop').mockReturnValue(true)
    const asked: Array<[string, Record<string, unknown>]> = []

    const text = await loadFoundDocumentText('Договоры/протокол.doc', {
      invoke: async <T,>(command: string, args: Record<string, unknown>) => {
        asked.push([command, args])
        return { text: 'Первый раздел протокола.' } as T
      },
    })

    expect(text).toBe('Первый раздел протокола.')
    expect(asked).toEqual([
      ['file_search_read', { reference: 'Договоры/протокол.doc', pageImage: false, forPreview: true }],
    ])
  })

  // Приёмка 8 в применении к тексту: сообщение с чипом синхронизируется, индекс — нет.
  test('без нативной стороны говорит, что документ на другом устройстве', async () => {
    const refusal = await loadFoundDocumentText('Договоры/протокол.doc').then(
      () => null,
      (error: unknown) => error,
    )

    expect((refusal as Error).message).toBe(i18n._(documentIsOnAnotherDevice))
    expect((refusal as Error).message).not.toBe(i18n._(documentIsUnreadable))
  })

  test('отказ индекса пересказывается теми же словами, что и отказ по байтам', async () => {
    spyOn(platform, 'isTauriDesktop').mockReturnValue(true)

    const refusal = await loadFoundDocumentText('Договоры/протокол.doc', {
      invoke: async () => {
        throw new Error('no such document in the index')
      },
    }).then(
      () => null,
      (error: unknown) => error,
    )

    expect((refusal as Error).message).toBe(i18n._(documentIsUnreadable))
    expect((refusal as Error).message).not.toContain('index')
  })
})

describe('что видно в панели', () => {
  const showText = async (readText: (path: string) => Promise<string>) => {
    render(
      <ContentViewProvider trackEvent={mock()}>
        <FoundDocumentTextPreview
          documentPath="Договоры/протокол.doc"
          fileName="протокол.doc"
          state={readyDoc()}
          readText={readText}
        />
      </ContentViewProvider>,
    )
    await settle()
  }

  // Приёмка 13: текст из индекса, подписанный текстом, и «Скачать» на месте.
  test('текст документа, подпись «только текст» и кнопка «Скачать»', async () => {
    await showText(async () => 'Первый раздел протокола.\n\nВторой раздел протокола.')

    expect(screen.getByText(/Первый раздел протокола/)).toBeTruthy()
    expect(screen.getByText(/Второй раздел протокола/)).toBeTruthy()
    expect(screen.getByText(new RegExp(i18n._(onlyTheDocumentsText)))).toBeTruthy()
    expect(screen.getByText('Download')).toBeTruthy()
  })

  // ⚠ Пустая панель прочиталась бы как сломанный документ. Краснеет, если пустой
  // ответ отдать в отрисовку текста как есть.
  test('пустой ответ индекса — это не текст, и панель так и говорит', async () => {
    await showText(async () => '   \n  ')

    expect(screen.getByText(i18n._(documentHasNoIndexedText))).toBeTruthy()
    expect(screen.getByText(i18n._(downloadItForTheLayout))).toBeTruthy()
  })

  test('отказ индекса показан словами, а не пустотой', async () => {
    await showText(async () => {
      throw new Error(i18n._(documentIsUnreadable))
    })

    expect(screen.getByText(i18n._(documentIsUnreadable))).toBeTruthy()
  })
})

describe('на собранной панели', () => {
  const openLocalFile = async (localFileId: string, fileName: string) => {
    render(
      <ContentViewProvider trackEvent={mock()}>
        <LocalPdfSidebarViewer localFileId={localFileId} fileName={fileName} />
      </ContentViewProvider>,
    )
    await settle()
  }

  // ⚠⚠ Приёмка 13 целиком: щелчок по найденному `.doc` открывает ТЕКСТ. Байты идут
  // мимо нативной стороны (в тестовой среде её нет), текст — через подменённый
  // вызов индекса; всё остальное — настоящая панель.
  test('найденный .doc открывает текст из индекса', async () => {
    rememberFoundDocument('found-1', 'Договоры/протокол.doc')
    spyOn(foundDocuments, 'localFileBlob').mockResolvedValue(
      new Blob([oleBytes], { type: 'application/x-ole-storage' }),
    )
    spyOn(foundDocuments, 'loadFoundDocumentText').mockResolvedValue('Первый раздел протокола.')

    await openLocalFile('found-1', 'протокол.doc')

    expect(screen.getByText(/Первый раздел протокола/)).toBeTruthy()
    expect(screen.getByText('Download')).toBeTruthy()
  })

  // ⚠⚠ Приёмка 14 на собранной панели: у вложения индекса нет, и поведение его
  // остаётся ПРЕЖНИМ — апстримный отказ, а не выдуманный текст.
  test('вложенный .doc по-прежнему получает апстримный отказ, а не текст', async () => {
    spyOn(foundDocuments, 'localFileBlob').mockResolvedValue(
      new Blob([oleBytes], { type: 'application/x-ole-storage' }),
    )
    const textFromIndex = spyOn(foundDocuments, 'loadFoundDocumentText').mockResolvedValue('не должно звучать')

    await openLocalFile('attachment-1', 'протокол.doc')

    expect(
      screen.getByText('Preview not available for this file type. Use the download button to view it.'),
    ).toBeTruthy()
    expect(textFromIndex).not.toHaveBeenCalled()
  })
})

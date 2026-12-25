/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Просмотрщик выбирается по ТИПУ, снифнутому по байтам доставки, а не по
 * расширению в имени файла.
 *
 * ## Зачем
 *
 * Байты приходят извне — из чужих папок, где имена давали люди и чужие программы,
 * — а `getFileType` (`src/widgets/document-result/file-type.ts`) отвечает на вопрос
 * «что обещает имя». Расхождение имени и содержимого у нас уже стоило зависшего
 * приложения. Штатные случаи, не выдуманные:
 *
 * - RTF под именем `.docx` — так выгружают документы системы документооборота;
 * - OLE под именем `.docx` — это `.docx`, ЗАЩИЩЁННЫЙ ПАРОЛЕМ: он начинается не с
 *   `PK`, а с `D0 CF 11 E0`;
 * - `.doc`, который на деле OOXML, — измеренный случай glossa: 114 файлов из 221.
 *
 * Все три сегодня получают ветвь по расширению и честный, но бесполезный отказ
 * «не удалось просмотреть». Для защищённого паролем документа это прямая неправда:
 * он исправен.
 *
 * Замысел: docs/superpowers/specs/2026-12-23-found-documents-have-one-authority-design.md,
 * раздел 7.5.
 *
 * ⚠ Имя при этом остаётся тем, что видит человек: врёт расширение, а не документ.
 * Подпись, заголовок панели и «Скачать» берут имя с диска.
 *
 * ⚠ Проверка «похоже ли на архив» перед разбором OOXML
 * (`./bytes-match-the-name.ts`) НЕ снимается: здесь та же задача решается раньше и
 * мягче, но последний рубеж остаётся.
 */

import { msg } from '@lingui/core/macro'
import type { FileType } from '@/widgets/document-result/file-type'

/**
 * Чем показывать локальный файл. Сверх апстримных типов — два случая, у которых
 * просмотрщика в апстриме нет: текст (RTF) и документ под паролем.
 */
export type PreviewKind = FileType | 'text' | 'protected'

/**
 * Снифнутый тип → чем это показывать. Типы записаны ровно так, как их отдаёт
 * glossa (`extract::sniff`, `tools/source.rs:138-149`).
 *
 * ⚠ Таблица намеренно короткая: в ней только те типы, где снифнутому ответу верят
 * БОЛЬШЕ, чем имени. Всё остальное оставляется имени — догадка по незнакомому типу
 * ломала бы вложения, где тип кладёт тот, кто вложил файл.
 */
const kindByMime: Readonly<Record<string, PreviewKind>> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/rtf': 'text',
  'text/rtf': 'text',
}

/**
 * Контейнер OLE: и старый офисный формат (`.doc`, `.xls`, `.ppt`), и оболочка
 * ЗАШИФРОВАННОГО OOXML. Различает эти два случая только имя, поэтому пароль
 * объявляется лишь при расхождении «имя обещает OOXML — внутри OLE».
 */
const oleStorage = 'application/x-ole-storage'

const ooxmlByName: ReadonlySet<FileType> = new Set<FileType>(['docx', 'xlsx', 'pptx'])

/**
 * Чем показывать файл: по снифнутому типу, а при его отсутствии — по имени.
 *
 * @param mimeType тип, снифнутый по байтам доставки; пустая строка, когда его нет.
 * @param byName ответ `getFileType` по имени файла — он же умолчание.
 */
export const previewKindFromBytes = (mimeType: string, byName: FileType): PreviewKind => {
  const mime = mimeType.split(';')[0].trim().toLowerCase()
  if (mime === oleStorage) {
    return ooxmlByName.has(byName) ? 'protected' : byName
  }
  return kindByMime[mime] ?? byName
}

/**
 * Документ под паролем. ⚠ Дескрипторы, а не строки: модуль разбирается на импорте,
 * и `t` тут приколотил бы язык загрузки. Экспортированы, чтобы тест сравнивал с
 * конкретным сообщением, а не с «непустым текстом отказа».
 *
 * ⚠ Только действие, без объяснений механики: почему OLE значит пароль — написано
 * выше, у кода, а не на экране.
 */
export const documentIsPasswordProtected = msg`This document is password-protected`

export const openProtectedDocumentInItsApp = msg`Open it in its own application.`

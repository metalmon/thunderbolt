/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Разбор выбирается по БАЙТАМ, а не по имени файла.
 *
 * ## Зачем
 *
 * Просмотрщик выбирается по расширению, а байты приходят извне: документы пишет
 * не приложение, и имена им дают люди и чужие программы. Человек переименовал
 * `отчёт.pdf` в `отчёт.docx` — обычное офисное дело, а корпус поиска состоит из
 * настоящих офисных файлов. Тогда разборщик docx получает PDF и начинает искать
 * в его хвосте оглавление zip.
 *
 * ⚠⚠ Пределы снимка от этого не спасают: они считают по тому, что «архив»
 * **заявил о себе**. Заявить можно что угодно.
 *
 * Проверка стоит несколько байтов и отвечает на единственный вопрос, который
 * здесь имеет смысл: похоже ли содержимое на то, чем файл назвался. Не похоже —
 * честный отказ с названной причиной, а не попытка разобрать.
 *
 * ⚠ Это первая половина правила «никогда не ронять приложение» (спека
 * `2026-12-23-file-search-never-takes-the-app-down-design.md`). Она снимает
 * очевидное даром; то, чего мы не предвидели, закрывает срок разбора.
 *
 * ⚠ Имя при этом остаётся тем, что показано человеку: врёт расширение, а не
 * документ.
 */

/** Сколько байтов нужно, чтобы узнать все подписи ниже. */
const peekBytes = 8

/** Подпись OOXML — это обычный zip: `PK\x03\x04`. Пустой архив начинается `PK\x05\x06`. */
const zipSignatures = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
]

/** `%PDF-` */
const pdfSignature = [0x25, 0x50, 0x44, 0x46, 0x2d]

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean =>
  signature.every((byte, index) => bytes[index] === byte)

/** Чем содержимое выглядит, независимо от имени. `null` — ни на что известное не похоже. */
export type SniffedKind = 'zip' | 'pdf'

export const sniff = (head: Uint8Array): SniffedKind | null => {
  if (zipSignatures.some((signature) => startsWith(head, signature))) {
    return 'zip'
  }
  return startsWith(head, pdfSignature) ? 'pdf' : null
}

/** Чем файл НАЗВАЛСЯ: какую подпись обязано иметь его содержимое. */
const expectedKind = (fileName: string): SniffedKind | null => {
  const extension = fileName.split('.').pop()?.toLowerCase()
  if (extension === 'pdf') {
    return 'pdf'
  }
  // Весь OOXML — zip: документ, книга, презентация.
  return extension && ['docx', 'xlsx', 'xlsm', 'pptx'].includes(extension) ? 'zip' : null
}

/**
 * Похоже ли содержимое на `kind`.
 *
 * ⚠ Непонятное содержимое — тоже «нет»: вопрос задают, только когда известно,
 * чего ждать, и «ни на что не похоже» означает, что разбирать нечего.
 */
export const looksLike = async (blob: Blob, kind: SniffedKind): Promise<boolean> => {
  const head = new Uint8Array(await blob.slice(0, peekBytes).arrayBuffer())
  return sniff(head) === kind
}

/**
 * Совпадают ли содержимое и имя. `true` и тогда, когда проверять нечего: для
 * расширения без известной подписи вопрос не задан, и выдумывать отказ нельзя.
 */
export const bytesMatchTheName = async (blob: Blob, fileName: string): Promise<boolean> => {
  const expected = expectedKind(fileName)
  return expected ? looksLike(blob, expected) : true
}

/**
 * Чем содержимое оказалось — для журнала, когда проверка отказала.
 *
 * ⚠ Отказ, который говорит только «не то», заставляет гадать о чужих байтах, а
 * это уже дважды стоило дня: «похоже на PDF» ведёт в доставку, «похоже ни на
 * что» — в кодировку, а размер в ноль — в то, что доставки не было вовсе.
 * Первые байты печатаются шестнадцатеричными: по ним узнаётся формат, но из них
 * не собрать содержимого документа.
 */
export const describeBytes = async (blob: Blob): Promise<Record<string, unknown>> => {
  const head = new Uint8Array(await blob.slice(0, peekBytes).arrayBuffer())
  return {
    size: blob.size,
    type: blob.type,
    looksLike: sniff(head) ?? 'unrecognised',
    head: [...head].map((byte) => byte.toString(16).padStart(2, '0')).join(' '),
  }
}

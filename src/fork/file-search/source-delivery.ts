/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** One cited document as the native side delivers it (`DeliveredSource` in Rust). */
export type DeliveredSource = {
  /** glossa's own line about what was delivered. The only part the model sees. */
  note: string
  name: string
  mime: string
  /** Размер документа в байтах. Отдаёт его Rust: байтов здесь может не быть вовсе. */
  size: number
  /** The document's bytes. Never reaches the model. Пусто на обычной доставке. */
  base64: string
}

/**
 * `DeliveredFileRef` (`src/fork/zeroclaw/outbound-resource-blob.ts`) — повторён
 * структурно, чтобы эта ветвь не зависела от чужого файла даже типом.
 */
type DeliveredRef = {
  localFileId: string
  filename: string
  mimeType: string
  size: number
  uri: string
}

/**
 * Answer with the shape a tool part must have for the chip to be drawn:
 * `deliveredFiles` beside the text (`isDeliveredToolPart`,
 * src/components/chat/assistant-message.tsx). Returning a bare string is what made
 * the first build deliver nothing while the model announced a file — the part had
 * no files to render.
 *
 * ⚠⚠ Копия документа в хранилище вложений больше НЕ делается: у найденного
 * документа подлинник один — файл на диске, достижимый через индекс по пути
 * (замысел: docs/superpowers/specs/2026-12-23-found-documents-have-one-authority-design.md).
 * Поэтому `takeInMcpResult` отсюда ушёл, а ref собирается сам — всё, из чего он
 * состоит, известно без единого байта. Заодно ушли две причины, по которым модель
 * могла соврать: заметка об отказе хранилища (отказывать стало нечему) и база
 * вложений, растущая на каждый процитированный документ.
 *
 * ⚠ Отказ по-прежнему возвращается отказом, но этажом выше: `files_source`
 * (tools.ts) отдаёт модели текст ошибки, когда сам invoke не удался.
 */
export const deliverSource = async (
  delivered: DeliveredSource,
  delivery: { fileName: string; localFileId: string; uri: string },
): Promise<{ text: string; deliveredFiles: DeliveredRef[] }> => {
  const ref: DeliveredRef = {
    localFileId: delivery.localFileId,
    filename: delivery.fileName,
    mimeType: delivered.mime,
    size: delivered.size,
    uri: delivery.uri,
  }
  try {
    // `src/fork/citations/**` живёт на `fork/additive`, которой эта ветвь не несёт,
    // а патч-ветвь исполняется только в составе собранного master — отсюда
    // отложенный импорт вместо обычного.
    const { rememberDeliveredRef } = await import('@/fork/citations/file-search-sources')
    rememberDeliveredRef(ref)
  } catch {
    // На дереве без соответствия чип всё равно рисуется: адрес допишет перечитывание
    // ref-а при отрисовке. Отсутствующий модуль не должен стоить доставки.
  }
  return { text: delivered.note, deliveredFiles: [ref] }
}

/** A page glossa rendered, as the native side hands it over. */
export type PageImage = { mime: string; base64: string }

/**
 * Put rendered pages where an image from an MCP server or a Mini App goes: into
 * the attachment store, and then onto the FOLLOWING user turn rather than into
 * the tool result. That split is the fork's own and it is the cheap one — bytes
 * inside a result are persisted with the message and replayed into every later
 * request, so one look at a page would cost its base64 again on every turn.
 *
 * Returns the text the model reads. The pages are not in it.
 */
export const handOverPages = async (
  text: string,
  images: readonly PageImage[],
  callId: string,
  pages: unknown,
): Promise<string> => {
  if (images.length === 0) {
    return text
  }
  try {
    const { takeInMcpResult } = await import('@/fork/mcp/resource-intake')
    const { announceStoredPages } = await import('@/fork/mcp/wrap-mcp-tools')
    const taken = takeInMcpResult(
      {
        content: [
          { type: 'text', text },
          ...images.map((image) => ({ type: 'image', data: image.base64, mimeType: image.mime })),
        ],
      },
      'files_read',
      callId,
    )
    await taken.written
    announceStoredPages(pages as never, taken.images, 'files_read', callId)
    return text
  } catch {
    // No intake on this tree: the text still answers, the page simply does not ride along.
    return text
  }
}

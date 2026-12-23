/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { attachmentCitation, isAttachmentSource } from '@/fork/citations/attachment-sources'
import { deliveredLocalFileId } from '@/fork/zeroclaw/outbound-resource-blob'
import type { LocalDocumentCitationSource } from '@/fork/zeroclaw/delivered-citations'
import { intakeUri } from '@/fork/mcp/resource-intake'
import { foundDocumentPath, rememberFoundDocument } from '@/fork/documents/found-document-paths'
import { deliveryCallIdPrefix, deliveryUriPrefix } from '@/fork/documents/found-document-paths'
import { getAttachment } from '@/lib/file-blob-storage'
import { safeFileNameString } from '@/lib/safe-file-name'
import { buildDocumentSideviewId, type CitationMap } from '@/types/citation'
import type { SourceMetadata } from '@/types/source'

/**
 * Documents found in the user's own folders, as entries in the turn's source registry.
 *
 * A document the search answered from is a source the reply draws claims from, exactly
 * as a web page is — but nothing registered it, so a `[1]` the model wrote against one
 * resolved to nothing. Observed on a live install, 22.12.2026. Same defect as
 * docs/development/attachment-citations.md, one case over. The design is
 * docs/superpowers/specs/2026-12-22-citing-found-documents-design.md.
 *
 * ⚠ The numbering is the registry's. `indexFor`/`collectSource` are closures inside
 * `createConfigs` (`src/integrations/thunderbolt-pro/tools.ts:61-88`) and a direct push
 * misses them, so the arithmetic is repeated here — against the SAME collector, so one
 * `[N]` still means one thing across a reply citing the web, an attachment and a found
 * document alike.
 */

/** The marker the model reads, byte for byte what the web tools emit. */
const sourceLabel = (index: number): string => `[Source ${index}] (cite as [${index}])`

/** Whether this registry entry is a found document rather than a web result. */
export const isFileSearchSource = (source: SourceMetadata): boolean => source.toolName === 'file_search'

/**
 * The document a `path#n` reference belongs to.
 *
 * The chunk is not the unit: the customer's decision of 22.12.2026 is that a source is
 * the whole document, so the ordinal is dropped. ⚠ A document path may itself hold a
 * `#`, so the ordinal is only stripped when the tail is digits and nothing else.
 */
export const documentPathOf = (reference: string): string => reference.replace(/#\d+$/, '')

/**
 * The registry key a found document deduplicates on, within a turn and across turns.
 *
 * It is NOT an address and is never navigated: `sourceToCitation` routes these to the
 * document branch, which carries no url at all. ⚠ That seam is mandatory — see
 * `src/lib/source-utils.ts`.
 */
export const documentKeyOf = (documentPath: string): string => `file-search://${documentPath}`

/** The document path back out of a registry key, for the delivery a click may need. */
const documentPathFromKey = (key: string): string => key.slice('file-search://'.length)

/** Whether this registry entry opens a local document rather than a web address. */
export const isLocalDocumentSource = (source: SourceMetadata): boolean =>
  isAttachmentSource(source) || isFileSearchSource(source)

/**
 * The citation a local-document entry renders as.
 *
 * An attached file and a found document render identically — a local file with no
 * address, opening the preview — so one builder serves both. A found document carries
 * one field more: the path its bytes can still be fetched from, because unlike an
 * attachment it was never delivered, and the click is the first time anyone asks for it.
 */
export const localDocumentCitation = (source: SourceMetadata, isPrimary: boolean): LocalDocumentCitationSource => {
  const citation = attachmentCitation(source, isPrimary)
  return isFileSearchSource(source) ? { ...citation, fileSearchReference: documentPathFromKey(source.url) } : citation
}

/**
 * Where the document's bytes live once delivered, and the call id that puts them there.
 *
 * ⚠⚠ One function, used by BOTH the registration and `files_source`, because the key is
 * a derivation of three inputs and two copies of that derivation is the anti-goal
 * "a marker with a record whose `localFileId` points at nothing". `takeInMcpResult`
 * builds `mcp://<callId>/<index>/<name>` and hashes it, so with the live `callId` (a
 * uuid) the key is new on every call; passing a derived one instead makes it knowable
 * at registration time, and stops a second delivery writing a second blob of the same
 * bytes.
 *
 * `index` is 0 because a delivery carries exactly one document part.
 *
 * ponytail: the key is derived from the reference the caller holds, not from the
 * canonical key glossa resolves it to. A citation always carries the canonical path
 * (it came from the search output), so a click is always right; only the model calling
 * `files_source` with a sloppier path writes a separate blob. Pass the canonical path
 * down from Rust if that ever matters.
 */
export const foundDocumentDelivery = (reference: string): { fileName: string; localFileId: string; uri: string } => {
  const documentPath = documentPathOf(reference)
  const fileName = documentPath.split('/').pop() || documentPath
  const uri = intakeUri(`${deliveryCallIdPrefix}${documentPath}`, 0, safeFileNameString(fileName))
  return { fileName, localFileId: deliveredLocalFileId(uri), uri }
}

/** The call id every `files_source` delivery is addressed under, derived from the path. */

/**
 * Путь документа обратно из uri его доставки (`mcp://files_source:<путь>/0/<имя>`).
 *
 * ⚠⚠ Обратная сторона {@link foundDocumentDelivery}, и живёт она рядом с ней
 * намеренно: вывод ключа доставки уже один раз существовал в двух копиях, и это
 * стоило дефекта. Хвост всегда ровно `/<индекс>/<имя>`, а в самом пути слэшей
 * сколько угодно — поэтому отрезаются два последних сегмента, а не разбирается
 * весь uri.
 *
 * @returns null для любого другого uri — ref доставки ZeroClaw или MCP адресом
 *   найденного документа не является.
 */
export const foundDocumentPathFromUri = (uri: string): string | null => {
  if (!uri.startsWith(deliveryUriPrefix)) {
    return null
  }
  const rest = uri.slice(deliveryUriPrefix.length)
  const lastSlash = rest.lastIndexOf('/')
  const cut = lastSlash > 0 ? rest.lastIndexOf('/', lastSlash - 1) : -1
  return cut > 0 ? rest.slice(0, cut) : null
}

/**
 * Запомнить адрес документа, который несёт ref доставки.
 *
 * ⚠⚠ Зовётся и там, где ref СОБИРАЮТ (`deliverSource`), и там, где его
 * перечитывают из сохранённого сообщения (`sourceFromRef`, `DeliveredFilesList`):
 * после перезагрузки страницы доставка заново не исполняется, а чип и цитата
 * рисуются — и адрес обязан найтись в обоих случаях. Для чужого ref'а это
 * пустое действие.
 */
export const rememberDeliveredRef = (ref: { localFileId: string; uri: string; filename: string }): void => {
  const documentPath = foundDocumentPathFromUri(ref.uri)
  if (!documentPath) {
    return
  }
  // ⚠ Страховка вторым слоём: адрес принимается, только если вывод доставки
  // воспроизводит ОБА поля ref-а. Граница (`ownNamespaceStripped` в
  // `outbound-resource-blob`) уже не пускает сюда чужой uri в нашем
  // пространстве имён — эта проверка стоит против ДРУГОГО: привязки чужого
  // `localFileId` к адресу и расхождения двух выводов ключа, которое в этом файле
  // уже было дефектом.
  const expected = foundDocumentDelivery(documentPath)
  if (expected.uri !== ref.uri || expected.localFileId !== ref.localFileId || expected.fileName !== ref.filename) {
    return
  }
  rememberFoundDocument(ref.localFileId, documentPath)
}

/**
 * Адрес документа, который открывает эта цитата, или null — тогда читать хранилище.
 *
 * Путь приходит двумя путями, и оба обязательны. Цитата из реестра несёт
 * `fileSearchReference` сама, и переживает перезагрузку вместе с сообщением.
 * Цитата, разрешённая через `deliveredFiles`, его НЕ несёт (`sourceFromRef` его
 * не кладёт) — за неё отвечает соответствие, записанное при сборке ref'а.
 * Вложение не даёт ни того, ни другого, и это правильный ответ: его байты
 * положили при получении, других взять неоткуда.
 */
export const documentAddressOf = (source: LocalDocumentCitationSource): string | null => {
  const { fileId } = source.documentMeta
  if (!fileId) {
    return null
  }
  return source.fileSearchReference ? documentPathOf(source.fileSearchReference) : (foundDocumentPath(fileId) ?? null)
}

/** The registry entry for one found document. */
const foundDocumentSource = (reference: string, index: number): SourceMetadata => {
  const documentPath = documentPathOf(reference)
  const { fileName, localFileId } = foundDocumentDelivery(documentPath)
  // Первый из трёх писателей соответствия: щелчок по `[N]` уходит в просмотр, а
  // просмотр знает только `localFileId` — путь ему взять больше неоткуда.
  rememberFoundDocument(localFileId, documentPath)
  return {
    index,
    url: documentKeyOf(documentPath),
    title: fileName,
    siteName: fileName.split('.').pop()?.toUpperCase() ?? '',
    localFileId,
    toolName: 'file_search',
  }
}

/** The highest citation number in `sources`, or 0 when there are none. */
const highestIndex = (sources: readonly SourceMetadata[]): number =>
  sources.reduce((highest, { index }) => Math.max(highest, index), 0)

/**
 * The collector the tools register into. A turn's web tools share the same array, which
 * is what keeps the numbering single.
 */
export type SourceRegistry = {
  sources: SourceMetadata[]
  priorSources: readonly SourceMetadata[]
}

/**
 * Register one found document and answer with its number — the number it already has
 * when the same document was registered earlier in this turn or in an earlier one.
 */
const registerDocument = (reference: string, registry: SourceRegistry): number => {
  const { sources, priorSources } = registry
  const key = documentKeyOf(documentPathOf(reference))
  const already = sources.find(({ url }) => url === key)
  if (already) {
    return already.index
  }
  const earlier = priorSources.findLast(({ url }) => url === key)
  const index = earlier ? earlier.index : Math.max(highestIndex(priorSources), highestIndex(sources)) + 1
  sources.push(foundDocumentSource(reference, index))
  return index
}

/**
 * A search hit's leading `path#ord` token, or null when the line is not a hit.
 *
 * glossa renders one hit as `path#ord · location · snippet` or `path#ord · snippet`
 * (`index/store.rs::display_line`), and follows the list with a match-profile paragraph
 * and, on an empty answer, `(no results)`. Only the lead token is read, and only when
 * it ends in `#<digits>` — which is what separates a hit from the prose around it.
 */
const referenceOfHitLine = (line: string): string | null => {
  const lead = line.split(' · ')[0]
  return /#\d+$/.test(lead) ? lead : null
}

/**
 * Rewrite a `files_search` answer so every document in it carries its citation number.
 *
 * ⚠ Every document, with no cap: "золото бывает в самом конце" — the customer's answer
 * of 22.12.2026 to a proposal to label only the first N by rank.
 */
export const labelSearchAnswer = (text: string, registry: SourceRegistry): string =>
  text
    .split('\n')
    .map((line) => {
      const reference = referenceOfHitLine(line)
      return reference ? `${line} ${sourceLabel(registerDocument(reference, registry))}` : line
    })
    .join('\n')

/**
 * Rewrite a `files_read` answer so the chunk carries its document's citation number.
 *
 * The marker is its own first line rather than a suffix: the answer is the document's
 * own text, and a number appended to its last line would read as part of it.
 */
export const labelReadAnswer = (text: string, reference: string, registry: SourceRegistry): string =>
  `${sourceLabel(registerDocument(reference, registry))}\n${text}`

/**
 * Open a cited local document: write down where it lives and raise the preview.
 *
 * Nothing is added to the conversation: the blob store has no enumeration and the chip
 * is decided by `isDeliveredToolPart`, so a write on its own renders nothing — which is
 * goal 2, "доставку в чат не надо, сразу в просмотр".
 *
 * ⚠⚠ Байты здесь больше НЕ доставляются и НЕ сверяются. У найденного документа
 * подлинник один — файл на диске; за ним сходит сам просмотр (`localFileBlob`), и
 * сходит каждый раз заново. Самовосстановление и сверка `bytesMatchTheName`,
 * стоявшие здесь, были лекарством от дубликата в хранилище, которого больше нет:
 * копия не делается ни на одном пути, значит и расходиться с именем нечему.
 * (`bytesMatchTheName` остаётся — её держит просмотрщик.)
 *
 * ⚠ Отказ говорит словами, и говорит его просмотр: нативной стороны нет (веб или
 * телефон, а сообщение синхронизируется), документ переехал, папку отключили. Для
 * этого адрес и пишется ДО открытия — пустой просмотр вместо слов это антицель.
 */
export const openLocalDocument = async (
  source: LocalDocumentCitationSource,
  showSideview: ((kind: 'local-file', id: string) => void) | undefined,
): Promise<void> => {
  const { fileId, fileName } = source.documentMeta
  if (!fileId) {
    return
  }
  const open = () => showSideview?.('local-file', buildDocumentSideviewId({ fileId, fileName }))
  const documentPath = documentAddressOf(source)
  if (documentPath) {
    // Третий из трёх писателей соответствия: цитата из реестра несёт путь сама, и
    // просмотр узнаёт его только отсюда.
    rememberFoundDocument(fileId, documentPath)
    open()
    return
  }
  // An attachment or a delivered file: its bytes were stored when it arrived, so a
  // miss here means this device never had them. Nothing to fetch, nothing to open.
  if (!(await getAttachment(fileId))) {
    return
  }
  open()
}

/** One of the three citation rewriters: text in, placeholders and their sources out. */
export type PlaceholderBuilder = (text: string, startKey: number) => { fullText: string; citations: CitationMap }

/**
 * Run the citation rewriters in order, each over what the previous one left.
 *
 * ⚠⚠ This replaces an `else-if` chain, and the difference is the whole point. The three
 * resolvers number differently — Haystack and delivered files resolve `[N]` POSITIONALLY
 * in their own array, the registry resolves it by the `index` it recorded — so the chain
 * meant that a turn which delivered a file resolved `[1]` to the delivery and left every
 * other `[N]` as plain text (`delivered-citations.ts:103-110`). Composing keeps the
 * existing precedence exactly: a number the earlier resolver knows is still its, and a
 * number it does not know — which the chain left as text — now gets a second chance.
 * A `{{CITE:k}}` placeholder holds no `[N]`, so a later pass cannot touch an earlier
 * one's work.
 *
 * Reordering them instead would have been the regression: a turn with a web source and
 * a ZeroClaw delivery would have had its `[N]` change meaning.
 */
export const composeCitationPlaceholders = (
  builders: readonly (PlaceholderBuilder | null)[],
): PlaceholderBuilder | null => {
  const active = builders.filter((builder): builder is PlaceholderBuilder => builder !== null)
  if (active.length === 0) {
    return null
  }
  if (active.length === 1) {
    return active[0]
  }
  return (text, startKey) => {
    const citations: CitationMap = new Map()
    let fullText = text
    let nextKey = startKey
    for (const build of active) {
      const pass = build(fullText, nextKey)
      fullText = pass.fullText
      for (const [key, value] of pass.citations) {
        citations.set(key, value)
      }
      nextKey += pass.citations.size
    }
    return { fullText, citations }
  }
}

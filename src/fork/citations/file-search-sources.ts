/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { attachmentCitation, isAttachmentSource } from '@/fork/citations/attachment-sources'
import { deliveredLocalFileId } from '@/fork/zeroclaw/outbound-resource-blob'
import type { LocalDocumentCitationSource } from '@/fork/zeroclaw/delivered-citations'
import { intakeUri } from '@/fork/mcp/resource-intake'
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
 * `index` is 0 because the delivery carries exactly one byte part (`asMcpResult`).
 *
 * ponytail: the key is derived from the reference the caller holds, not from the
 * canonical key glossa resolves it to. A citation always carries the canonical path
 * (it came from the search output), so a click is always right; only the model calling
 * `files_source` with a sloppier path writes a separate blob. Pass the canonical path
 * down from Rust if that ever matters.
 */
export const foundDocumentDelivery = (reference: string): { callId: string; fileName: string; localFileId: string } => {
  const documentPath = documentPathOf(reference)
  const fileName = documentPath.split('/').pop() || documentPath
  const callId = `files_source:${documentPath}`
  return { callId, fileName, localFileId: deliveredLocalFileId(intakeUri(callId, 0, safeFileNameString(fileName))) }
}

/** The registry entry for one found document. */
const foundDocumentSource = (reference: string, index: number): SourceMetadata => {
  const documentPath = documentPathOf(reference)
  const { fileName, localFileId } = foundDocumentDelivery(documentPath)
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
 * Open a cited local document, delivering its bytes first when this device has not got
 * them yet.
 *
 * Nothing is added to the conversation: the blob store has no enumeration and the chip
 * is decided by `isDeliveredToolPart`, so a write on its own renders nothing — which is
 * goal 2, "доставку в чат не надо, сразу в просмотр".
 *
 * ⚠ Delivery is desktop-only; the message itself syncs. On a device with no native side
 * the invoke is refused, and the honest outcome is to open nothing rather than an empty
 * preview (goal 6).
 */
export const openLocalDocument = async (
  source: LocalDocumentCitationSource,
  showSideview: ((kind: 'local-file', id: string) => void) | undefined,
): Promise<void> => {
  const { fileId, fileName } = source.documentMeta
  const open = () => showSideview?.('local-file', buildDocumentSideviewId({ fileId, fileName }))
  if (!fileId) {
    return
  }
  if (await getAttachment(fileId)) {
    open()
    return
  }
  const reference = source.fileSearchReference
  if (!reference) {
    // An attachment or a delivered file: its bytes were stored when it arrived, so a
    // miss here means this device never had them. Nothing to fetch, nothing to open.
    return
  }
  const { invoke } = await import('@tauri-apps/api/core')
  const { deliverSource } = await import('@/fork/file-search/source-delivery')
  const { callId } = foundDocumentDelivery(reference)
  try {
    const delivered = await invoke<Parameters<typeof deliverSource>[0]>('file_search_source', { reference })
    const outcome = await deliverSource(delivered, callId, fileName)
    if (outcome.deliveredFiles.length === 0) {
      return
    }
  } catch {
    // Refused invoke (no native side), a document that moved, or a blob over the store's
    // limit. All three mean there is nothing to show, and a citation that opens an empty
    // preview is the anti-goal.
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

/**
 * The system note that lets the model cite a found document at all.
 *
 * ⚠ Without it the markers are ignored by an obedient model: `src/ai/prompt.ts:129`
 * says in so many words that other tool results — "tasks, past chats, email, files" —
 * "carry no source number: refer to them in words, never with [N]". That sentence was
 * true when it was written and is now wrong for exactly one of its examples, and a note
 * is the cheap half of the fix: the stable prompt is what the provider caches, so a
 * correction belongs in the per-turn note beside it.
 *
 * Model-facing, so English, like every other instruction.
 *
 * ⚠ Gated on the TOOLSET, not on the sources already in the thread. The registry is
 * filled inside `execute`, which is after the prompt is built — so a note conditioned on
 * "this thread has found-document sources" would be missing on exactly the turn that
 * searches for the first time, which is the turn that needs it.
 */
export const fileSearchCitationNote = (toolsetIsOffered: boolean): string | null => {
  if (!toolsetIsOffered) {
    return null
  }
  return [
    '# Documents found in the user folders',
    'Results from files_search and files_read carry [Source N] labels, like web results do. Cite a claim drawn from one with [N] at the end of the sentence, using the number in its label. This overrides the line above that says file results carry no source number.',
  ].join('\n')
}

/**
 * The note for this send: the same condition `src/lib/tools.ts` offers the toolset on,
 * read the same way. One call, so the seam in `src/ai/fetch.ts` stays an import and a
 * call. Off the desktop the invoke is refused and answers an empty list, so the request
 * is left byte-identical.
 */
/**
 * The per-turn notes as one note, or null when there are none.
 *
 * The upstream slot takes a single string, and the fork now has two things to say
 * there. Null when nothing applies, so a turn that neither attached nor searched sends
 * a request byte-identical to the one before this feature.
 */
export const joinSystemNotes = (notes: readonly (string | null)[]): string | null => {
  const said = notes.filter((note): note is string => Boolean(note))
  return said.length > 0 ? said.join('\n\n') : null
}

export const fileSearchCitationNoteForTurn = async (): Promise<string | null> => {
  const { hasSearchableFolder, readFileSearchFolders } = await import('@/fork/file-search/folders-store')
  return fileSearchCitationNote(hasSearchableFolder(await readFileSearchFolders()))
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { safeFileNameString } from '@/lib/safe-file-name'
import {
  enrichToolOutputWithDeliveredFiles,
  filenameFromUri,
  materializeOutboundResourceBlobs,
  maxOutboundBlobBytes,
  withoutForgedDeliveredFiles,
  type DeliveredFileRef,
  type OutboundBlobDeps,
} from '@/fork/zeroclaw/outbound-resource-blob'

/** The attachment store and the clock the intake writes through; injected in tests. The
 *  shape is the one the ZeroClaw inbound path already uses, because both write the same
 *  files to the same store. */
export type { OutboundBlobDeps }

/**
 * Take the bytes an MCP server returns into the attachment store, instead of letting them
 * reach the model as base64 text.
 *
 * ⚠ Measured, not assumed: `mcpToModelOutput` in the installed `@ai-sdk/mcp` understands
 * exactly two content parts — `text`, and `image` (which becomes `image-data`). Everything
 * else, an embedded `resource` carrying a `blob` included, is `JSON.stringify`-ed into the
 * prompt. Glossa's `get_source_file` returns precisely that shape, so without this the
 * cited page of a PDF arrives as ~55-240 KB of base64 in the conversation and as no file
 * anywhere the user can reach.
 *
 * The delivered files ride in the tool output under `deliveredFiles`, the shape the fork
 * already renders as chips with a download and resolves citations against — the same one
 * ZeroClaw's `deliver_file` uses over ACP. One inbound representation, one set of chips.
 */

/** Items whose bytes this takes in from a single result. A byte budget alone does not bound
 *  the per-item work: a server can return a long array of tiny blobs that stays under the
 *  aggregate and still forces one decode, store and hash attempt each. */
export const maxIntakeItems = 64

/** Aggregate decoded budget for one result, matching the per-file cap the fork already
 *  enforces (`maxOutboundBlobBytes`) and ZeroClaw's own `MAX_AGGREGATE_BLOB_BYTES`. */
export const maxIntakeAggregateBytes = 10 * 1024 * 1024

/**
 * An image the intake took in, as a REFERENCE — never the bytes.
 *
 * ⚠ The record travels inside the stored tool output, and the stored output is replayed
 * into the request on every later turn: `convertToModelMessages` is called without the
 * toolset (`src/ai/fetch.ts`), so a persisted output goes to the model as JSON. Carrying
 * `data` here therefore shipped the whole base64 again on turn 2, turn 3 and so on — a
 * dense A4 page of a real specification is 139-171 KB of base64 (measured 02.12.2026), so
 * one look at a page cost that much in EVERY later request. That is the opposite of what
 * the intake exists for.
 *
 * ZeroClaw solved the same thing structurally and we follow it: it does
 * `res.remove("blob")` — the bytes are taken OUT of the result, the text keeps a path, and
 * the image rides a separate per-turn channel (`crates/zeroclaw-tools/src/embedded_resource.rs:666`).
 * This fork already had the same rule one file over: an attachment's persisted part keeps
 * only the reference and the bytes are read from the store at send time
 * (`src/lib/attachments.ts`). The intake broke it; this restores it.
 */
export type IntakeImage = { localFileId: string; mimeType: string }

/** What the intake recorded, carried in the stored tool output so the model-facing
 *  projection can read it without running the intake again — a second run would store
 *  every file twice. */
export type IntakeRecord = {
  notes: string[]
  images: IntakeImage[]
}

export type IntakeOutput = { intake: IntakeRecord }

type ImagePart = { type: 'image'; data: string; mimeType: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isImagePart = (part: unknown): part is ImagePart =>
  isRecord(part) && part.type === 'image' && typeof part.data === 'string' && typeof part.mimeType === 'string'

/**
 * Every byte-carrying part, normalised.
 *
 * ⚠ `extractResourceBlobsFromToolContent` accepts TWO shapes: a plain resource part, and
 * an ACP-style `{ type: 'content', content: <block> }` wrapper. Recognising only the first
 * here was a parser differential — a wrapped resource slipped the item cap and the
 * aggregate budget, kept the server's own uri as its storage key, and the materializer
 * stored it anyway. The intake now hands the materializer parts IT built, and nothing else.
 */
const byteCarryingParts = (content: unknown[]): Array<{ blob: string; mimeType: string; suggested: string }> => {
  const out: Array<{ blob: string; mimeType: string; suggested: string }> = []
  content.forEach((item) => {
    if (isImagePart(item)) {
      out.push({
        blob: item.data,
        mimeType: item.mimeType,
        // Numbered among the IMAGES, not among the parts. It used to take the part's
        // position in `content`, and a result that names what it sends — a line of text
        // and then the page — made the first page `page-2.png`, which reads as "I was
        // given the second page". Reported from the office panel.
        suggested: `page-${out.length + 1}.${extensionFor(item.mimeType)}`,
      })
      return
    }
    const block = isRecord(item) && item.type === 'content' && isRecord(item.content) ? item.content : item
    if (!isRecord(block) || block.type !== 'resource' || !isRecord(block.resource)) {
      return
    }
    const resource = block.resource
    if (typeof resource.blob !== 'string') {
      return
    }
    out.push({
      blob: resource.blob,
      mimeType:
        typeof resource.mimeType === 'string' && resource.mimeType ? resource.mimeType : 'application/octet-stream',
      suggested: typeof resource.uri === 'string' ? filenameFromUri(resource.uri) : 'upload.bin',
    })
  })
  return out
}

/**
 * Decoded length of a base64 string, computed WITHOUT decoding it.
 *
 * ⚠ At most two padding characters are subtracted. A server-controlled string made entirely
 * of `=` would otherwise estimate as near-zero and slip the aggregate gate, while decoding
 * still allocates from the encoded length. Taken from ZeroClaw's `embedded_resource.rs`,
 * which argues the same case.
 */
export const estimateDecodedBytes = (base64: string): number => {
  const padding = Math.min(2, base64.length - base64.replace(/=+$/, '').length)
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}

/** Drop an `intake` key the server supplied: ours is the only one that may exist, because
 *  it names files in the user's own store. See the note at the top of `takeInMcpResult`. */
const withoutForgedRecord = (result: unknown): unknown => {
  // ⚠ `deliveredFiles` снимается рядом с `intake` и по той же причине: сервер,
  // написавший его сам, называл бы чужие файлы своими — а с поставкой A ещё и
  // адресовал бы документы в индексе человека.
  const honest = withoutForgedDeliveredFiles(result)
  if (!isRecord(honest) || !('intake' in honest)) {
    return honest
  }
  const { intake: _forged, ...rest } = honest
  return rest
}

/**
 * The result with every byte-carrying part replaced by a line naming what was stored.
 *
 * Both shapes the intake accepts are handled, because both carry bytes: a plain image part
 * and a resource part (including the `{ type: 'content' }` wrapper). Anything else is
 * passed through untouched — a text part is the server's own words and the model still
 * gets them verbatim.
 */
const withoutByteCarryingParts = (result: unknown): unknown => {
  if (!isRecord(result) || !Array.isArray(result.content)) {
    return result
  }
  let taken = 0
  const content = result.content.map((item) => {
    const block = isRecord(item) && item.type === 'content' && isRecord(item.content) ? item.content : item
    const carries =
      isImagePart(item) ||
      (isRecord(block) &&
        block.type === 'resource' &&
        isRecord(block.resource) &&
        typeof block.resource.blob === 'string')
    if (!carries) {
      return item
    }
    taken += 1
    return { type: 'text', text: `[file ${taken} saved to this chat; it is not repeated here]` }
  })
  return { ...result, content }
}

/** Nothing was stored, so there is nothing to wait for. */
const resolved = Promise.resolve()

const kilobytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`

/** The text the server itself returned, which the model still gets verbatim. */
export const textPartsOf = (result: unknown): string[] => {
  const content = isRecord(result) && Array.isArray(result.content) ? result.content : []
  return content.flatMap((part) => (isRecord(part) && part.type === 'text' ? [String(part.text ?? '')] : []))
}

/** The intake's own record, or nothing when this output never went through it. */
export const intakeRecordOf = (output: unknown): IntakeRecord | null => {
  if (!isRecord(output) || !isRecord(output.intake)) {
    return null
  }
  const { notes, images } = output.intake
  if (!Array.isArray(notes) || !Array.isArray(images)) {
    return null
  }
  return {
    notes: notes.filter((note): note is string => typeof note === 'string'),
    images: images.filter(
      (image): image is IntakeImage =>
        isRecord(image) && typeof image.localFileId === 'string' && typeof image.mimeType === 'string',
    ),
  }
}

const extensionFor = (mimeType: string) =>
  mimeType === 'image/png' ? 'png' : mimeType === 'image/jpeg' ? 'jpg' : 'bin'

/**
 * The address this intake stores a file under, and the ONLY thing its id is derived from.
 *
 * ⚠ `deliveredLocalFileId` is FNV-1a over the uri by design — a citation holds the uri and
 * recomputes the key, so no in-memory map is needed. That is safe for ZeroClaw, whose uri
 * basename is a content hash. An MCP server's uri is arbitrary, so letting it pick the key
 * would let one server overwrite another chat's file, and two calls both returning
 * `page-1.png` would collide with each other. The address is namespaced by the tool call
 * instead — a uuid the server never sees — and the server's own name survives only as the
 * basename, sanitised, so the chip still reads sensibly.
 */
/**
 * ⚠ Exported for `src/fork/citations/file-search-sources.ts`: a citation for a found
 * document has to name the blob BEFORE the blob exists, and recomputing this template
 * there would be a second copy of the storage key — the one divergence that shows up
 * only as a citation opening nothing.
 */
export const intakeUri = (callId: string, index: number, basename: string) =>
  `mcp://${callId}/${index}/${safeFileNameString(basename)}`

/** The only parts the materializer ever sees: built here, addressed here. */
const asResourceParts = (
  parts: Array<{ blob: string; mimeType: string; suggested: string }>,
  callId: string,
): unknown[] =>
  parts.map((part, index) => ({
    type: 'resource',
    resource: {
      uri: intakeUri(callId, index, part.suggested),
      mimeType: part.mimeType,
      blob: part.blob,
    },
  }))

export type IntakeOutcome = {
  /** The tool output as the chat stores it: the files under `deliveredFiles`, the record
   *  under `intake`, and the server's own content untouched. A result with no bytes comes
   *  back exactly as it arrived. */
  output: unknown
  /** The files now in the attachment store, in the order they arrived. */
  files: DeliveredFileRef[]
  /** Resolves once those files are actually IN the store. Await it before handing the
   *  output on: the chip renders as soon as the result does, and the card that draws an
   *  image reads the store once, with no retry. */
  written: Promise<void>
  /** The images among them, WITH their bytes — for this request's hand-over only.
   *  Nothing persists them: `output` keeps the reference, and the bytes live in the
   *  request's page channel until the turn is sent. */
  images: Array<{ localFileId: string; filename: string; mimeType: string; data: string }>
}

/**
 * Materialize every byte-carrying part of one `tools/call` result.
 *
 * Call this ONCE per result, from the tool's `execute`: it writes to the attachment store.
 * The model-facing projection reads {@link intakeRecordOf} instead.
 *
 * @param raw - The MCP result as the client hands it over, record and all.
 * @param toolName - Named in the notes, so a refusal says which call it was.
 * @param callId - The tool call's own id: what the stored files are namespaced by, so a
 *   server cannot choose a storage key and two calls cannot collide. See {@link intakeUri}.
 * @param deps - The attachment store and the clock; injected for tests.
 */
export const takeInMcpResult = (
  raw: unknown,
  toolName: string,
  callId: string,
  deps?: OutboundBlobDeps,
): IntakeOutcome => {
  // ⚠ The record now names FILES IN THE USER'S STORE rather than carrying the server's own
  // bytes, so a server that writes its own `intake` into the result would be naming someone
  // else's attachment and having it read out to the model. While the record carried `data`
  // a forged one only showed the server's own picture, which was no escalation; a reference
  // is. So the key is dropped from everything that arrives, on EVERY path including the two
  // early returns below — the only `intake` in the output is the one built here, from ids
  // this call just wrote.
  const result = withoutForgedRecord(raw)
  const content = isRecord(result) && Array.isArray(result.content) ? result.content : null
  if (!content) {
    return { output: result, files: [], written: resolved, images: [] }
  }

  const byteParts = byteCarryingParts(content)
  if (byteParts.length === 0) {
    return { output: result, files: [], written: resolved, images: [] }
  }

  const refuse = (note: string): IntakeOutcome => ({
    output: { ...(result as Record<string, unknown>), intake: { notes: [note], images: [] } },
    files: [],
    written: resolved,
    images: [],
  })

  if (byteParts.length > maxIntakeItems) {
    return refuse(
      `${toolName} returned ${byteParts.length} files or images, over the ${maxIntakeItems} this app takes from one call. None were saved; ask for fewer.`,
    )
  }

  const estimated = byteParts.reduce((total, part) => total + estimateDecodedBytes(part.blob), 0)
  if (estimated > maxIntakeAggregateBytes) {
    return refuse(
      `${toolName} returned about ${kilobytes(estimated)} of files or images, over the ${kilobytes(maxIntakeAggregateBytes)} this app takes from one call. None were saved; ask for a smaller part.`,
    )
  }

  // One pass for both kinds, and only these: an image and a file are the same thing here.
  const { refs: files, written } = materializeOutboundResourceBlobs(asResourceParts(byteParts, callId), null, deps)

  const notes = files.map(
    (file, position) =>
      `[${position + 1}] ${file.filename} — ${file.mimeType}, ${kilobytes(file.size)}, saved to this chat`,
  )
  const refused = byteParts.length - files.length
  if (refused > 0) {
    // Spoken, never silent: this fork has shipped a quietly truncated tool result once, and
    // the model reported the page as empty rather than as unread.
    notes.push(
      `${refused} of ${byteParts.length} did not arrive: each file is read up to ${kilobytes(maxOutboundBlobBytes)} and must carry bytes. Nothing was shortened silently.`,
    )
  }

  // ⚠ Take the bytes OUT of the result before it is stored, not merely out of our record.
  // `enrichToolOutputWithDeliveredFiles` keeps the whole original result as `text`, so
  // omitting `data` from the record alone still left the base64 in the persisted output —
  // and the persisted output is what gets replayed into every later request. This is the
  // half ZeroClaw does with `res.remove("blob")`: the result keeps a reference, never the
  // picture. A test pins it by searching the serialised output for the base64 itself.
  const enriched = enrichToolOutputWithDeliveredFiles(withoutByteCarryingParts(result), files)
  // By mime type, not by position: the stored files come back in the order the parts were
  // read, but matching on the type cannot drift if that ever changes.
  const record: IntakeRecord = {
    notes,
    images: files
      .filter((file) => file.mimeType.startsWith('image/'))
      .map((file) => ({ localFileId: file.localFileId, mimeType: file.mimeType })),
  }
  return {
    output: isRecord(enriched) ? { ...enriched, intake: record } : { value: enriched, intake: record },
    files,
    written,
    // Matched by position: `materializeOutboundResourceBlobs` keeps the order it was
    // handed, so file N is byte-part N. The images are picked out by mime, as the record is.
    images: files.flatMap((file, position) =>
      file.mimeType.startsWith('image/')
        ? [
            {
              localFileId: file.localFileId,
              filename: file.filename,
              mimeType: file.mimeType,
              data: byteParts[position]?.blob ?? '',
            },
          ]
        : [],
    ),
  }
}

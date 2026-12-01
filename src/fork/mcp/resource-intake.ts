/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  enrichToolOutputWithDeliveredFiles,
  materializeOutboundResourceBlobs,
  maxOutboundBlobBytes,
  type DeliveredFileRef,
  type OutboundBlobDeps,
} from '@/fork/zeroclaw/outbound-resource-blob'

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

export type IntakeImage = { data: string; mediaType: string }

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

const resourceBlobOf = (part: unknown): string | null =>
  isRecord(part) && part.type === 'resource' && isRecord(part.resource) && typeof part.resource.blob === 'string'
    ? part.resource.blob
    : null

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
        isRecord(image) && typeof image.data === 'string' && typeof image.mediaType === 'string',
    ),
  }
}

/** A synthetic resource part, so an image walks the same path a file does and lands as the
 *  same chip. The uri is what the delivered id and the citation are derived from. */
const imageAsResource = (part: ImagePart, index: number) => {
  const extension = part.mimeType === 'image/png' ? 'png' : part.mimeType === 'image/jpeg' ? 'jpg' : 'bin'
  return {
    type: 'resource',
    resource: {
      uri: `mcp-image://${index + 1}/page-${index + 1}.${extension}`,
      mimeType: part.mimeType,
      blob: part.data,
    },
  }
}

export type IntakeOutcome = {
  /** The tool output as the chat stores it: the files under `deliveredFiles`, the record
   *  under `intake`, and the server's own content untouched. A result with no bytes comes
   *  back exactly as it arrived. */
  output: unknown
  /** The files now in the attachment store, in the order they arrived. */
  files: DeliveredFileRef[]
}

/**
 * Materialize every byte-carrying part of one `tools/call` result.
 *
 * Call this ONCE per result, from the tool's `execute`: it writes to the attachment store.
 * The model-facing projection reads {@link intakeRecordOf} instead.
 *
 * @param result - The MCP result as the client hands it over.
 * @param toolName - Named in the notes, so a refusal says which call it was.
 * @param deps - The attachment store and the clock; injected for tests.
 */
export const takeInMcpResult = (result: unknown, toolName: string, deps?: OutboundBlobDeps): IntakeOutcome => {
  const content = isRecord(result) && Array.isArray(result.content) ? result.content : null
  if (!content) {
    return { output: result, files: [] }
  }

  const images = content.filter(isImagePart)
  const byteParts = content.filter((part) => isImagePart(part) || resourceBlobOf(part) !== null)
  if (byteParts.length === 0) {
    return { output: result, files: [] }
  }

  const refuse = (note: string): IntakeOutcome => ({
    output: { ...(result as Record<string, unknown>), intake: { notes: [note], images: [] } },
    files: [],
  })

  if (byteParts.length > maxIntakeItems) {
    return refuse(
      `${toolName} returned ${byteParts.length} files or images, over the ${maxIntakeItems} this app takes from one call. None were saved; ask for fewer.`,
    )
  }

  const estimated = byteParts.reduce((total, part) => {
    const base64 = isImagePart(part) ? part.data : (resourceBlobOf(part) ?? '')
    return total + estimateDecodedBytes(base64)
  }, 0)
  if (estimated > maxIntakeAggregateBytes) {
    return refuse(
      `${toolName} returned about ${kilobytes(estimated)} of files or images, over the ${kilobytes(maxIntakeAggregateBytes)} this app takes from one call. None were saved; ask for a smaller part.`,
    )
  }

  // One pass for both kinds: an image becomes a resource part so the existing materializer
  // stores it, names it and returns the same ref a file gets.
  const asResources = content.map((part, index) => (isImagePart(part) ? imageAsResource(part, index) : part))
  const files = materializeOutboundResourceBlobs(asResources, null, deps)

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

  const enriched = enrichToolOutputWithDeliveredFiles(result, files)
  const record: IntakeRecord = { notes, images: images.map((p) => ({ data: p.data, mediaType: p.mimeType })) }
  return {
    output: isRecord(enriched) ? { ...enriched, intake: record } : { value: enriched, intake: record },
    files,
  }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/** One cited document as the native side delivers it (`DeliveredSource` in Rust). */
export type DeliveredSource = {
  /** glossa's own line about what was delivered. The only part the model sees. */
  note: string
  name: string
  mime: string
  /** The document's bytes. Never reaches the model. */
  base64: string
}

/**
 * The document in the shape the fork's resource intake already materializes —
 * one `resource` part with a blob, exactly as an MCP server would send it. The
 * intake was built for MCP but is not tied to it, so this is reuse rather than a
 * second path into the attachment store.
 */
export const asMcpResult = (delivered: DeliveredSource, fileName = delivered.name) => ({
  content: [
    { type: 'text', text: delivered.note },
    {
      type: 'resource',
      resource: {
        // `filenameFromUri` takes the last segment, so the name rides here.
        uri: `file-search:///${fileName}`,
        mimeType: delivered.mime,
        blob: delivered.base64,
      },
    },
  ],
})

/**
 * Put the delivered document into the user's attachment store, so it reaches
 * them as a chip with "Open", and answer the model with the note alone.
 *
 * The intake lives on `fork/additive`, which owns `src/fork/mcp/**`. This branch
 * does not carry that file, and a fork branch is only ever type-checked and run
 * as part of the assembled master — hence the deferred import rather than a
 * top-level one. On a tree without the intake the document simply is not
 * delivered and the model still gets an honest note; it never throws, because a
 * missing chip must not cost the answer.
 */
/**
 * What the model is told once the intake has run. glossa's own note says the
 * document was delivered IN FULL — true of what glossa produced, not of what
 * reached the user: the attachment store refuses an oversized blob without
 * throwing, so a swallowed refusal had the model reporting a file the person
 * never got. When nothing landed, the intake's own note is the honest answer.
 */
export const noteFor = (outcome: { files: unknown[]; output: unknown }, delivered: DeliveredSource): string => {
  if (outcome.files.length > 0) {
    return delivered.note
  }
  const notes = (outcome.output as { intake?: { notes?: string[] } } | null)?.intake?.notes
  return notes && notes.length > 0 ? notes.join(' ') : `The document ${delivered.name} was not delivered to the user.`
}

/**
 * Put the delivered document into the user's attachment store and answer with
 * the shape a tool part must have for the chip to be drawn: `deliveredFiles`
 * beside the text (`isDeliveredToolPart`, src/components/chat/assistant-message.tsx).
 * Returning a bare string is what made the first build deliver nothing while
 * the model announced a file — the part had no files to render.
 *
 * The intake lives on `fork/additive`, which owns `src/fork/mcp/**`; this branch
 * does not carry it and a fork branch only ever runs as part of the assembled
 * master, hence the deferred import. When it cannot be reached NOTHING was
 * delivered, so the text says exactly that rather than glossa's "in full".
 */
export const deliverSource = async (
  delivered: DeliveredSource,
  callId: string,
  fileName?: string,
): Promise<{ text: string; deliveredFiles: unknown[] }> => {
  try {
    const { takeInMcpResult } = await import('@/fork/mcp/resource-intake')
    const outcome = takeInMcpResult(asMcpResult(delivered, fileName), 'files_source', callId)
    // The chip renders as soon as this output does, and the card that draws an
    // image reads the store once with no retry, so wait for the write.
    await outcome.written
    return { text: noteFor(outcome, delivered), deliveredFiles: outcome.files }
  } catch {
    return { text: `The document ${delivered.name} was not delivered to the user.`, deliveredFiles: [] }
  }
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

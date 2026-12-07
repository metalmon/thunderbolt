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
export const asMcpResult = (delivered: DeliveredSource) => ({
  content: [
    { type: 'text', text: delivered.note },
    {
      type: 'resource',
      resource: {
        // `filenameFromUri` takes the last segment, so the name rides here.
        uri: `file-search:///${delivered.name}`,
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

export const deliverSource = async (delivered: DeliveredSource, callId: string): Promise<string> => {
  try {
    const { takeInMcpResult } = await import('@/fork/mcp/resource-intake')
    const outcome = takeInMcpResult(asMcpResult(delivered), 'files_source', callId)
    // The chip renders as soon as the result does, and the card reads the store
    // once with no retry, so the file must be in it before the answer goes on.
    await outcome.written
    return noteFor(outcome, delivered)
  } catch {
    return delivered.note
  }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { Tool, ToolSet } from 'ai'
import type { ImageSupport } from '@shared/defaults/models'
import { intakeRecordOf, takeInMcpResult, textPartsOf, type OutboundBlobDeps } from './resource-intake'
import type { PageChannel } from './page-channel'

/**
 * Wrap an MCP server's discovered tools so a result that carries bytes becomes a file in
 * this chat, and the model is told what arrived instead of being handed base64.
 *
 * A tool whose result carries no bytes passes through untouched — same output, same
 * model-facing projection — so wrapping costs nothing for the servers that only answer
 * text.
 */

/**
 * Whether this provider's path carries an image INSIDE a tool result.
 *
 * ⚠ Retired 02.12.2026: `toolResultCarriesImages`, which asked whether the provider path
 * carries an image INSIDE a tool result (measured: yes on `@ai-sdk/anthropic:2344` and on
 * OpenAI's Responses path `:3216`, no on Chat Completions `:275`, which is what
 * `createOpenAICompatible` speaks — llama.cpp, LM Studio, Otari, Custom, OpenRouter,
 * managed, Tinfoil). The question no longer matters: the image never goes inside the
 * result on any provider, because whatever sits there is persisted and replayed into every
 * later request. One delivery path, the following `user` turn, on all of them.
 */

export type WrapMcpToolsOptions = {
  /**
   * What is KNOWN about this model reading images — including "nothing".
   *
   * Three answers, not two, because the third is the common one in a closed perimeter:
   * a model nobody declared resolves to `undefined`, and saying "you cannot read images"
   * about it asserts something we did not measure. The note says which of the three it
   * was, so an operator reading the transcript can tell "this model has no eyes" from
   * "nobody told the client whether it has eyes" — the second is fixed by declaring
   * `imageSupport` on the row (`backend/src/fork/models/deployment-models.ts`), and the
   * first is not fixable at all.
   */
  modelSeesImages: ImageSupport | undefined
  /** The attachment store and the clock; injected for tests. */
  deps?: OutboundBlobDeps
  /** Where a stored page is announced for this request's hand-over. See `page-channel.ts`. */
  pages?: PageChannel
}

// Generic in the toolset's own type: the caller hands over the map one MCP client
// returned and merges the result back into the same slot, so widening it to `ToolSet`
// here would make the call site unassignable.
/**
 * What the model is told about images that arrived. Shared with the Mini App path so both
 * sources say the same thing.
 *
 * ⚠ The third case is not cosmetic. A model nobody declared resolves to `undefined`, and
 * the note used to say "you cannot read images" about it — asserting a measurement that
 * was never taken, and sending whoever read the transcript looking for a fault in the
 * tool rather than for a missing declaration.
 */
/**
 * Tell the request's channel which stored files are pages the model may be shown.
 *
 * Images only: a spreadsheet saved from the same result is a chip in the thread, not
 * something to put in front of a vision model.
 */
export const announceStoredPages = (
  pages: PageChannel | undefined,
  images: ReadonlyArray<{ localFileId: string; filename: string; mimeType: string; data: string }>,
  toolName: string,
  toolCallId: string,
): void => {
  if (!pages || images.length === 0) {
    return
  }
  pages.take(
    toolCallId,
    images.map(({ localFileId, filename, mimeType, data }) => ({
      localFileId,
      filename,
      mimeType,
      data,
      toolName,
    })),
  )
}

/**
 * The image parts a projection speaks for one call, or none.
 *
 * ⚠ This is the hand-over on the path that actually runs the built-in agent. Pi takes an
 * image block in a tool result and, on the OpenAI-completions wire, hoists it into a
 * following `user` message itself — text in the `tool` message, then
 * "Attached image(s) from tool result:" with `image_url`
 * (`@earendil-works/pi-ai/dist/api/openai-completions.js:972`), gated on the model
 * declaring image input, which `built-in-adapter.ts` sets from the same verdict as the
 * note below. `shared/agent-core/mcp-tools.ts` maps a `media` part to that block. So the
 * delivery is Pi's, measured and maintained there, and ours is one part in a projection.
 *
 * The bytes come from the request's channel, so a projection built on a LATER request
 * finds nothing and speaks only the note — the fork's "current turn in full, history as
 * text" rule, falling out of where the bytes are kept.
 */
export const pageMediaParts = (
  pages: PageChannel | undefined,
  toolCallId: string,
  support: ImageSupport | undefined,
): Array<{ type: 'media'; data: string; mediaType: string }> =>
  support === 'supported'
    ? (pages?.of(toolCallId) ?? [])
        .filter((page) => page.data.length > 0)
        .map((page) => ({ type: 'media' as const, data: page.data, mediaType: page.mimeType }))
    : []

export const imageNote = (count: number, support: ImageSupport | undefined): string => {
  if (support === 'supported') {
    return `${count} image(s) came with this result; they are saved to the chat and shown to you right after this, as a separate turn.`
  }
  if (support === 'unsupported') {
    return `${count} image(s) came with this result and are saved to the chat, but you cannot read images — you are not being shown them.`
  }
  return `${count} image(s) came with this result and are saved to the chat, but whether this model can read an image has not been declared, so you are not being shown them. Say so if asked: the operator declares it on the model's catalog row.`
}

export const wrapMcpToolsWithIntake = <T extends ToolSet>(
  tools: T,
  { modelSeesImages, deps, pages }: WrapMcpToolsOptions,
): T => {
  const wrapped: Record<string, Tool> = {}
  for (const [name, mcpTool] of Object.entries(tools)) {
    const execute = mcpTool.execute
    if (!execute) {
      wrapped[name] = mcpTool
      continue
    }
    wrapped[name] = {
      ...mcpTool,
      // The one place the bytes are taken in: `toModelOutput` must not repeat it, or every
      // file would be stored twice. It reads the record this leaves behind instead.
      execute: async (input, options) => {
        const taken = takeInMcpResult(await execute(input, options), name, options.toolCallId, deps)
        // Wait for the store: the chip renders as soon as this output does, and the card
        // that draws an image reads the store exactly once, with no retry.
        await taken.written
        announceStoredPages(pages, taken.images, name, options.toolCallId)
        return taken.output
      },
      /*
       * The projection carries TEXT only — never the image, on any provider.
       *
       * It used to hand the bytes over inside the result wherever the path could carry
       * them (Anthropic, OpenAI's Responses). That looked like the tidier delivery and was
       * the more expensive one: whatever sits in a tool result is persisted with the
       * message and replayed into every later request, so one look at a page cost its full
       * base64 again on turn 2, turn 3 and so on — 139-171 KB for a dense A4 page, measured.
       *
       * So the image rides the following `user` turn instead, on every provider, and only
       * for the turn that asked for it. That is ZeroClaw's own split — the result keeps a
       * reference, the image travels beside it
       * (`crates/zeroclaw-tools/src/embedded_resource.rs:666`) — and it leaves exactly one
       * delivery path to reason about rather than two.
       */
      toModelOutput: ({ output, toolCallId }) => {
        const record = intakeRecordOf(output)
        const spoken = [...textPartsOf(output), ...(record?.notes ?? [])]
        const images = record?.images ?? []
        if (images.length > 0) {
          spoken.push(imageNote(images.length, modelSeesImages))
        }
        return {
          type: 'content',
          value: [
            ...spoken.map((text) => ({ type: 'text' as const, text })),
            ...pageMediaParts(pages, toolCallId, modelSeesImages),
          ],
        }
      },
    } as Tool
  }
  return wrapped as T
}

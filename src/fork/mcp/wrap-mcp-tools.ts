/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { Tool, ToolSet } from 'ai'
import { intakeRecordOf, takeInMcpResult, textPartsOf, type OutboundBlobDeps } from './resource-intake'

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
 * Measured in the installed packages, not assumed:
 * - `@ai-sdk/anthropic` maps `image-data` to a real base64 image block (`:2344`).
 * - `@ai-sdk/openai`'s default callable builds the Responses model (`:6875`), whose
 *   content mapping turns `image-data` into `input_image` (`:3216`).
 * - the same package's Chat Completions path `JSON.stringify`s the whole content array
 *   (`:275`) — and that is what `createOpenAICompatible` speaks, which is every local and
 *   gateway provider this fork has: llama.cpp, LM Studio, Otari, Custom, OpenRouter,
 *   managed and Tinfoil.
 *
 * So on the perimeter's own models an image cannot reach the model this way at all. The
 * file is still saved and shown; the model is told in words. Delivering it as a following
 * `user` turn is the documented workaround and is not this revision's work.
 */
export const toolResultCarriesImages = (provider: string): boolean => provider === 'anthropic' || provider === 'openai'

export type WrapMcpToolsOptions = {
  /**
   * Whether an image inside a tool result actually reaches this model.
   *
   * Two facts, both needed, and only the caller knows them: the model must read images at
   * all, and the provider path must carry one inside a `tool` result. Measured in the
   * installed packages — Anthropic maps `image-data` to a real image block
   * (`@ai-sdk/anthropic/dist/index.js:2344`), OpenAI's Responses path maps it to
   * `input_image` (`@ai-sdk/openai/dist/index.js:3216`), and OpenAI's Chat Completions
   * path — what llama.cpp and LM Studio speak — `JSON.stringify`s the whole content array
   * (`:275`). On that last path an image cannot be delivered this way, so it is counted in
   * the note rather than pretended at.
   */
  imagesReachModel: boolean
  /** The attachment store and the clock; injected for tests. */
  deps?: OutboundBlobDeps
}

// Generic in the toolset's own type: the caller hands over the map one MCP client
// returned and merges the result back into the same slot, so widening it to `ToolSet`
// here would make the call site unassignable.
export const wrapMcpToolsWithIntake = <T extends ToolSet>(
  tools: T,
  { imagesReachModel, deps }: WrapMcpToolsOptions,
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
      execute: async (input, options) =>
        takeInMcpResult(await execute(input, options), name, options.toolCallId, deps).output,
      toModelOutput: ({ output }) => {
        const record = intakeRecordOf(output)
        const spoken = [...textPartsOf(output), ...(record?.notes ?? [])]
        const images = record?.images ?? []
        if (images.length > 0 && !imagesReachModel) {
          spoken.push(
            `${images.length} image(s) came with this result and are saved to the chat, but this model is reached over a path that cannot carry an image inside a tool result — you are not being shown them.`,
          )
        }
        return {
          type: 'content',
          value: [
            ...spoken.map((text) => ({ type: 'text' as const, text })),
            ...(imagesReachModel
              ? images.map((image) => ({ type: 'image-data' as const, data: image.data, mediaType: image.mediaType }))
              : []),
          ],
        }
      },
    } as Tool
  }
  return wrapped as T
}

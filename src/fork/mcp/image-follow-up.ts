/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ModelMessage } from 'ai'
import { intakeRecordOf, type IntakeImage } from './resource-intake'

/**
 * Hand a tool's images to the model as a user turn, on the paths where a tool result
 * cannot carry one.
 *
 * ⚠ Measured in the installed packages: inside a `tool` result an image survives only on
 * Anthropic (`@ai-sdk/anthropic/dist/index.js:2344`) and on OpenAI's Responses path
 * (`@ai-sdk/openai/dist/index.js:3216`). The Chat Completions path — what
 * `createOpenAICompatible` speaks, so llama.cpp, LM Studio, Otari, Custom, OpenRouter,
 * managed and Tinfoil — `JSON.stringify`s the whole content array (`:275`). That is the
 * perimeter's own path, and it is the one that needs a document page looked at.
 *
 * A following `user` message is the documented way round, and this fork already proves it
 * reaches those endpoints: `src/ai/image-support-probe.ts` asks a model the colour of a
 * 64×64 PNG over exactly this wire, as `{ type: 'image', image: new URL(dataUrl) }`.
 *
 * ⚠ Only the LAST step's images are handed over, and only for that one step. The reasoning
 * is the fork's existing attachment rule (`src/lib/attachments.ts`): bytes are delivered
 * for the latest turn and never replayed, because one image a model rejects would otherwise
 * replay forever and fail every later send in the thread. A page the model has already seen
 * stays in the conversation as the chip and the note, not as bytes.
 */

/** A step as this needs to read it — the SDK's `StepResult`, narrowed to what matters. */
type StepLike = { toolResults?: ReadonlyArray<{ output?: unknown }> }

/** The images the most recent step's tool results took in, in arrival order. */
export const intakeImagesOfLastStep = (steps: ReadonlyArray<StepLike>): IntakeImage[] => {
  const last = steps.at(-1)
  if (!last?.toolResults) {
    return []
  }
  return last.toolResults.flatMap((result) => intakeRecordOf(result.output)?.images ?? [])
}

/**
 * The user turn that carries those images, or null when there is nothing to carry.
 *
 * The text says where they came from, so the model does not read them as something the
 * person sent: a page it is being shown to judge, not a request.
 */
export const imageFollowUpMessage = (images: readonly IntakeImage[]): ModelMessage | null => {
  if (images.length === 0) {
    return null
  }
  return {
    role: 'user',
    content: [
      {
        type: 'text',
        text:
          images.length === 1
            ? 'The tool you just called returned this page as an image. It is shown to you here because this connection cannot carry an image inside a tool result. Look at it and answer the question you were asked; it is not a new request.'
            : `The tool you just called returned ${images.length} pages as images. They are shown to you here because this connection cannot carry an image inside a tool result. Look at them and answer the question you were asked; they are not a new request.`,
      },
      ...images.map((image) => ({
        type: 'image' as const,
        image: new URL(`data:${image.mediaType};base64,${image.data}`),
      })),
    ],
  }
}

/**
 * Append the follow-up to a step's messages when the path needs it.
 *
 * @param messages - The messages the SDK is about to send for this step.
 * @param steps - The steps run so far; only the last one's images are handed over.
 * @param imagesReachModel - Whether a tool result already carried them (then this is a
 *   no-op, and the model is not shown the same page twice).
 */
export const withImageFollowUp = (
  messages: ModelMessage[],
  steps: ReadonlyArray<StepLike>,
  imagesReachModel: boolean,
): ModelMessage[] => {
  if (imagesReachModel) {
    return messages
  }
  const follow = imageFollowUpMessage(intakeImagesOfLastStep(steps))
  return follow ? [...messages, follow] : messages
}

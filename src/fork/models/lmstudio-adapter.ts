/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ImageSupport } from '@shared/defaults/models'

/* Fork-owned (metalmon / Volt). Do not upstream. */

import {
  asRecord,
  byId,
  collapseIdentical,
  emptyDiscovery,
  isErrorBody,
  positiveInt,
  reasoningUnknown,
  serverRoot,
  type Discovery,
  type DiscoveredModel,
  type DiscoveredModelKind,
  type JsonGet,
  type ReasoningAnswer,
} from './discovery'

/**
 * LM Studio answers everything in one call to its own REST API.
 *
 * Pinned to **v1**. v0 reports a different `type` taxonomy (`embeddings` against v1's
 * `embedding`, and at least one model that is `vlm` in v0 and `llm` in v1) and carries no
 * reasoning at all. Measured: v1 is 6956 bytes against v0's 3353 for the same models.
 */
const modelsPath = '/api/v1/models'

/**
 * v1's taxonomy. Anything unfamiliar is `other` rather than a guess.
 *
 * `decision` is LM Studio's router — measured on the stand, four of them sit in the list
 * beside the chat models (`kev-9b`, `kev-4b`, `lev`, `laya`, each with a `decision_type`).
 * Nothing here can hold a conversation with one.
 */
const kindFromType = (type: unknown): DiscoveredModelKind =>
  type === 'llm' ? 'chat' : type === 'embedding' ? 'embedding' : type === 'decision' ? 'router' : 'other'

/**
 * A missing `capabilities.reasoning` is **unknown**, never absent.
 *
 * Measured on two installations: `unsloth/qwen3.5-4b` at `Q4_K_S`, identical size, carries
 * `reasoning: {allowed_options:["off","on"],default:"on"}` on a workstation and no
 * `reasoning` at all on the stand. Toggling LM-Link proved the cause — a model reached
 * over the link arrives without the field, so absence marks the delivery path, not the
 * model. There is no honest way to read it as "cannot think".
 */
const readReasoning = (capabilities: Record<string, unknown> | undefined): ReasoningAnswer => {
  const reasoning = asRecord(capabilities?.reasoning)
  const options = reasoning?.allowed_options
  if (!Array.isArray(options) || options.length === 0) {
    return reasoningUnknown
  }
  const levels = options.filter((option): option is string => typeof option === 'string')
  if (levels.length === 0) {
    return reasoningUnknown
  }
  const fallback = reasoning?.default
  return typeof fallback === 'string' ? { kind: 'levels', levels, default: fallback } : { kind: 'levels', levels }
}

/**
 * The live window when an instance is loaded, else the model's maximum.
 *
 * `loaded_instances[].config.context_length` is what the server will actually accept this
 * minute; `max_context_length` is the ceiling. Reporting the ceiling while a smaller
 * instance is loaded would let the compaction budget overshoot by a factor of two.
 */
const readContextWindow = (entry: Record<string, unknown>): number | undefined => {
  const instances = Array.isArray(entry.loaded_instances) ? entry.loaded_instances : []
  for (const instance of instances) {
    const loaded = positiveInt(asRecord(asRecord(instance)?.config)?.context_length)
    if (loaded !== undefined) {
      return loaded
    }
  }
  return positiveInt(entry.max_context_length)
}

export const discoverLmStudio = async (baseUrl: string, get: JsonGet): Promise<Discovery> => {
  // A transport failure is allowed to propagate: an unreachable server is not a server
  // with no models, and telling the two apart is the difference between a user who can
  // fix the address and one who thinks the feature is broken.
  const body = await get(`${serverRoot(baseUrl)}${modelsPath}`)
  // This server answers 200 with {"error": …} for an endpoint it does not know, so the
  // body decides, not the status.
  if (isErrorBody(body)) {
    return emptyDiscovery
  }
  const listed = asRecord(body)?.models
  if (!Array.isArray(listed)) {
    return emptyDiscovery
  }

  const entries = collapseIdentical(listed)
    .map(asRecord)
    .filter((entry): entry is Record<string, unknown> => entry !== undefined)
    .filter((entry) => typeof entry.key === 'string' && entry.key.length > 0)
    .map((entry) => {
      const id = entry.key as string
      const capabilities = asRecord(entry.capabilities)
      const toolUse = capabilities?.trained_for_tool_use
      // `capabilities.vision` is a boolean when reported, so the answer is definite —
      // this is what makes a local vision model work without a probe or a declaration.
      const vision = capabilities?.vision
      return {
        model: {
          id,
          displayName: typeof entry.display_name === 'string' ? entry.display_name : undefined,
          kind: kindFromType(entry.type),
        } satisfies DiscoveredModel,
        window: readContextWindow(entry),
        reasoning: readReasoning(capabilities),
        tools: typeof toolUse === 'boolean' ? toolUse : ('unknown' as const),
        images:
          typeof vision === 'boolean' ? ((vision ? 'supported' : 'unsupported') as ImageSupport) : ('unknown' as const),
      }
    })

  const window = byId(entries.map(({ model, window }) => ({ id: model.id, value: window })))
  const reasoning = byId(entries.map(({ model, reasoning }) => ({ id: model.id, value: reasoning })))
  const tools = byId(entries.map(({ model, tools }) => ({ id: model.id, value: tools })))
  const images = byId(entries.map(({ model, images }) => ({ id: model.id, value: images })))

  return {
    models: entries.map(({ model }) => model),
    contextWindow: (id) => window(id) ?? 'unknown',
    reasoning: (id) => reasoning(id) ?? reasoningUnknown,
    tools: (id) => tools(id) ?? 'unknown',
    images: (id) => images(id) ?? 'unknown',
  }
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { ImageSupport } from '@shared/defaults/models'

/* Fork-owned (metalmon / Volt). Do not upstream. */

/**
 * What a local inference server can be asked about the models it serves.
 *
 * Every answer has three states, not two: known, **absent** (the server says the model
 * does not do this) and **unknown** (the server did not say). Collapsing the last two is
 * the bug this type exists to prevent — a model whose reasoning options merely went
 * unreported must not be rendered as a model that cannot think, and a context window
 * nobody reported must not become a zero, which switches auto-summarisation off in
 * silence (`shared/agent-core/compaction.ts`).
 */

/** Fetches a URL and parses the body as JSON. Rejects on a transport failure. */
export type JsonGet = (url: string) => Promise<unknown>

export type ReasoningAnswer =
  | { kind: 'levels'; levels: readonly string[]; default?: string }
  | { kind: 'absent' }
  | { kind: 'unknown' }

export const reasoningUnknown: ReasoningAnswer = { kind: 'unknown' }
export const reasoningAbsent: ReasoningAnswer = { kind: 'absent' }

/**
 * What the model is for, as the server classifies it.
 *
 * `other` means the server used a word we do not know — kept distinct from the two it
 * does use, so an unfamiliar type can be offered rather than silently dropped.
 */
export type DiscoveredModelKind = 'chat' | 'embedding' | 'router' | 'other'

export type DiscoveredModel = {
  /** Sent verbatim. Without `--alias` a llama.cpp id is a Windows path; never prettify it. */
  id: string
  displayName?: string
  kind: DiscoveredModelKind
}

export type Discovery = {
  models: readonly DiscoveredModel[]
  /** The live window, in tokens. Never 0 — a model nobody reported is `'unknown'`. */
  contextWindow: (modelId: string) => number | 'unknown'
  reasoning: (modelId: string) => ReasoningAnswer
  tools: (modelId: string) => boolean | 'unknown'
  /**
   * Whether the server says this model reads images.
   *
   * Both engines answer it outright — llama.cpp in `/props` as
   * `modalities.vision`, LM Studio per model as `capabilities.vision` — so this is
   * read, never probed and never left to the operator to declare. It feeds
   * upstream's own image-support cache, which is what both the composer and the
   * agent path consult (`src/ai/image-support.ts`).
   */
  images: (modelId: string) => ImageSupport | 'unknown'
}

/** A reachable server that reported nothing, so every question answers "unknown". */
export const emptyDiscovery: Discovery = {
  models: [],
  contextWindow: () => 'unknown',
  reasoning: () => reasoningUnknown,
  tools: () => 'unknown',
  images: () => 'unknown',
}

/**
 * The server's own root, derived from the OpenAI-compatible base URL a user entered.
 * Both servers put their native endpoints beside `/v1`, not under it. A path prefix from
 * a reverse proxy is preserved, so only the trailing `/v1` is dropped.
 */
export const serverRoot = (baseUrl: string): string => {
  const url = new URL(baseUrl)
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/+$/, '')
}

/** True when a 200 body is in fact this server's error envelope. */
export const isErrorBody = (body: unknown): boolean =>
  typeof body === 'object' && body !== null && 'error' in body && (body as { error: unknown }).error != null

/**
 * Drops entries equal to an earlier one in every field. LM Studio splices in models
 * served over LM-Link from a neighbouring machine and carries no field marking which is
 * which, so a byte-identical pair is one model listed twice — nothing could label them
 * apart in a picker.
 */
export const collapseIdentical = <T>(entries: readonly T[]): T[] => {
  const seen = new Set<string>()
  return entries.filter((entry) => {
    const key = JSON.stringify(entry)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/** A positive integer, or undefined for anything else — including 0 and a stray string. */
export const positiveInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined

/** Reads a known-shape record off an unknown JSON value. */
export const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/** Builds a lookup from a model id to whatever was discovered for it. */
export const byId = <T>(entries: readonly { id: string; value: T }[]): ((id: string) => T | undefined) => {
  const map = new Map(entries.map(({ id, value }) => [id, value]))
  return (id) => map.get(id)
}

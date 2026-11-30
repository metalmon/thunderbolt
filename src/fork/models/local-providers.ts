/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

/* Deliberately a leaf: the composer reaches this for catalog predicates, so it must not
 * pull a provider runtime in behind it. The transport lives in `local-server-fetch.ts`. */

/** Providers whose models are served by a server on this machine or its network. */
export const localModelProviders = ['llamacpp', 'lmstudio'] as const

export type LocalModelProvider = (typeof localModelProviders)[number]

/** A type predicate, so an early return narrows the provider union for the code below it. */
export const isLocalModelProvider = (provider: string | null | undefined): provider is LocalModelProvider =>
  localModelProviders.includes(provider as LocalModelProvider)

/**
 * What Pi itself passes for a keyless endpoint.
 *
 * `getClientApiKey` in `@earendil-works/pi-ai`'s openai-completions client throws only
 * when there is neither a key nor an `authorization` header; with a header present it
 * passes the literal `"unused"`. So the value exists purely to build a header, and
 * handing it the same placeholder is the sanctioned path rather than a trick. The header
 * that reaches the server is harmless: `llama-server` without `--api-key` ignores it, and
 * the address is loopback or private.
 *
 * Scoped to the local providers on purpose. A `custom` model on a loopback address keeps
 * today's behaviour and stays on the legacy pipeline, so nothing existing changes.
 */
export const piKeylessPlaceholder = 'unused'

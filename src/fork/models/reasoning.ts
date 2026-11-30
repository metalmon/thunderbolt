/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

import { noReasoningEffort, reasoningEfforts, type ReasoningCapabilities } from '@shared/reasoning-effort'
import type { ReasoningAnswer } from './discovery'
import { discoverLocalEndpoint } from './local-discovery'
import { isLocalModelProvider } from './local-providers'

/**
 * What a local server reported, as a control the selector already knows how to draw.
 *
 * Three shapes and no fourth:
 * - a ladder of named levels, narrowed onto the shared list and ordered lowest first;
 * - a toggle, for `["off","on"]` — the same `kind: 'toggle'` Pi's adaptive Anthropic
 *   models produce;
 * - no control at all, for a template that honours no level **and** for a server too old
 *   to say. The two look the same on purpose: neither is a licence to invent controls.
 *
 * What this deliberately does not do is turn llama.cpp's budget presets into an effort
 * ladder. Upstream's own rule, in `parseTinfoilReasoningCatalog`, is to read native
 * effort support and "never the provider's lossy low/medium/high preset map" — and
 * low/medium/high is exactly what that server maps to 512/2048/8192 thinking tokens. We
 * give up a knob the server would accept so that one effort name means one thing across
 * every provider in this client. `thinking_budget_tokens` is never sent.
 */
export const toReasoningCapabilities = (answer: ReasoningAnswer): ReasoningCapabilities => {
  if (answer.kind !== 'levels') {
    return noReasoningEffort
  }
  const reported = new Set(answer.levels)
  if (reported.size === 2 && reported.has('off') && reported.has('on')) {
    return { kind: 'toggle', efforts: ['none', 'high'] }
  }
  const efforts = reasoningEfforts.filter((effort) => reported.has(effort))
  return efforts.length > 0 ? { efforts } : noReasoningEffort
}

/**
 * What a local inference server says about one of its models, or undefined when the model
 * is not served by one — the seam in `src/ai/reasoning-effort.ts` branches on that.
 */
export const localReasoningCapabilities = async (model: {
  provider: string | null
  model: string | null
  url: string | null
  apiKey?: string | null
}): Promise<ReasoningCapabilities | undefined> => {
  if (!isLocalModelProvider(model.provider)) {
    return undefined
  }
  // Advisory: a server that will not answer leaves the selector with no control rather
  // than failing the send.
  try {
    const discovery = await discoverLocalEndpoint(model.provider, model.url, { apiKey: model.apiKey })
    return toReasoningCapabilities(discovery.reasoning(model.model ?? ''))
  } catch {
    return noReasoningEffort
  }
}

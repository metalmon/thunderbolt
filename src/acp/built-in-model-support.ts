/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Catalog data only: the composer must not import the adapter or provider runtimes.
import { ANTHROPIC_MODELS as anthropicModels } from '@earendil-works/pi-ai/providers/anthropic.models'
import { isLocalModelProvider } from '@/fork/models/local-providers'
import type { Model } from '@/types'
import { managedAnthropicCatalog } from '@/ai/managed-model-id'

const piProviders = new Set<Model['provider']>([
  'anthropic',
  'openai',
  'custom',
  'openrouter',
  'otari',
  'thunderbolt',
  'tinfoil',
  // Fork: without these two `supportsPiCompaction` is false for every local model, and
  // auto-summarisation never runs on them — which is the whole point of discovering the
  // context window in the first place.
  'llamacpp',
  'lmstudio',
  // Fork: and the deployment's own lane, which was added later and missed this list —
  // so the perimeter's only models answered "does not offer context compaction" while
  // their measured window sat in the same tooltip. It needs no case of its own below:
  // the key lives on the server and the address is our backend, so there is nothing
  // on the row to check.
  'managed',
])

/** Whether a model is eligible for Pi resolution. Tinfoil has no legacy fallback. */
export const isPiModelCandidate = (model: Pick<Model, 'provider' | 'toolUsage'>): boolean =>
  piProviders.has(model.provider) && (model.provider === 'tinfoil' || model.toolUsage !== 0)

/** Match Pi's resolvable models without loading its engine or opening a transport. */
export const supportsPiCompaction = (
  model: Pick<Model, 'provider' | 'toolUsage' | 'model' | 'vendor' | 'apiKey' | 'url'>,
): boolean => {
  if (!isPiModelCandidate(model)) {
    return false
  }
  if (model.provider === 'anthropic') {
    return Object.hasOwn(anthropicModels, model.model)
  }
  if (model.provider === 'thunderbolt' && model.vendor === 'anthropic') {
    return Object.hasOwn(anthropicModels, managedAnthropicCatalog(model.model).catalogModelId)
  }
  if (model.provider === 'openai' || model.provider === 'openrouter') {
    return Boolean(model.apiKey)
  }
  if (model.provider === 'custom') {
    return Boolean(model.url && model.apiKey)
  }
  // Fork: a local inference server needs an address, never a key.
  if (isLocalModelProvider(model.provider)) {
    return Boolean(model.url)
  }
  return true
}

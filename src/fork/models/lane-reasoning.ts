/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * Reasoning capabilities for a model served by the deployment's own lane.
 *
 * The sibling `reasoning.ts` answers for a LOCAL server the client can reach itself. A
 * perimeter deployment is the other shape: the inference server is reachable only by the
 * backend, so the backend measures and publishes, and this turns the published answer
 * into the control the effort selector already knows how to draw.
 *
 * The narrowing is `toReasoningCapabilities`, shared with the local path on purpose — a
 * ladder of named levels, a toggle for `off`/`on`, and no control at all for a template
 * that honours none. One effort name means one thing across every provider in this
 * client, and inventing a ladder from anything else is what upstream's own rule forbids.
 */

import type { ReasoningCapabilities } from '@shared/reasoning-effort'
import type { Model } from '@/types'
import type { ModelFacts } from './model-facts'
import { modelReasoningEfforts } from './model-facts'
import { toReasoningCapabilities } from './reasoning'

/**
 * What the deployment reported for this row, or undefined when it reported nothing.
 *
 * Undefined is not `noReasoningEffort`: the caller has other sources, and claiming "no
 * levels" for a model nobody measured would silence a control that should have appeared.
 *
 * @param model - the row to answer for
 * @param facts - the facts `/config` published, or undefined on an older backend
 */
export const laneReasoningCapabilities = (
  model: Pick<Model, 'id' | 'provider'>,
  facts: ModelFacts | undefined,
): ReasoningCapabilities | undefined => {
  if (model.provider !== 'managed') {
    return undefined
  }
  const levels = modelReasoningEfforts(model, facts)
  return levels === undefined ? undefined : toReasoningCapabilities({ kind: 'levels', levels })
}

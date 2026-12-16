/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md / CLAUDE.md: additive fork surface). */

/**
 * What the deployment's own endpoint says about its models, applied to the rows the
 * client already has.
 *
 * The backend measures (it is the only side that can see the inference server) and
 * publishes the answer beside `defaults.models` rather than inside it, because that set
 * is version-gated and its version is constant for a build — a measurement placed there
 * would never reach a device that had already applied the set.
 *
 * ⚠⚠ Nothing here writes to the models table, and that is the whole design.
 * `updateModelInTransaction` deliberately drops `defaultHash`, while `hashModel` counts
 * `contextWindow` — so persisting a measured window would mark a DEFAULT row as
 * user-modified, and reconciliation would stop managing it for good: a later rename, a
 * retired model, a new row would never reach it again. The measurement is merged into
 * the row in memory instead, at the one place the list is read.
 */

import type { Model } from '@/types'

/** One row's measured properties, as `/config` publishes them. */
export type ModelFact = {
  /** The name the server answers to — the row's `model`, not its id. */
  model: string
  /** Whether the server is serving it right now. False is never a reason to drop a row. */
  present: boolean
  contextWindow: number | null
  /** Empty means the server reported no levels — a control that must NOT be drawn. */
  reasoningEfforts: string[]
}

/** Facts keyed by the catalog row's own id. Absent on a backend that predates them. */
export type ModelFacts = Readonly<Record<string, ModelFact>>

/**
 * Merge measured windows into the rows they describe.
 *
 * Returns the array unchanged — the same reference — when nothing matched, so a render
 * that depends on the list does not churn on every poll of an unrelated fact.
 *
 * @param models - rows as the database holds them
 * @param facts - what `/config` published, or undefined on an older backend
 */
export const applyModelFacts = (models: Model[], facts: ModelFacts | undefined): Model[] => {
  if (!facts) {
    return models
  }
  let changed = false
  const merged = models.map((model) => {
    const measured = facts[model.id]?.contextWindow
    if (measured === undefined || measured === null || measured === model.contextWindow) {
      return model
    }
    changed = true
    return { ...model, contextWindow: measured }
  })
  return changed ? merged : models
}

/**
 * The effort levels the server named for a row, or undefined when it said nothing.
 *
 * The two are different answers and the caller must keep them apart: an empty list is
 * "this model honours no effort levels", while undefined is "nobody asked yet".
 *
 * @param model - the row whose id keys the facts
 * @param facts - what `/config` published, or undefined on an older backend
 */
export const modelReasoningEfforts = (model: Pick<Model, 'id'>, facts: ModelFacts | undefined): string[] | undefined =>
  facts?.[model.id]?.reasoningEfforts

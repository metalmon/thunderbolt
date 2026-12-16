/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useConfigStore } from '@/api/config-store'
import { getDefaultModelForThread, getSelectedModel } from '@/dal'
import type { AnyDrizzleDatabase } from '@/db/database-interface'
import type { Model } from '@/types'

/**
 * The model a thread should open with, or null when this installation has none.
 *
 * A local model is only needed by the BUILT-IN agent: a voltd agent carries its own, and
 * blocking the chat for a missing local model would also block the agents that do not
 * need one. Upstream cannot express that — its catalog always seeds a model, so
 * `getSelectedModel` treats an empty table as an error and throws.
 *
 * Narrow on purpose: only the "no model at all" case becomes null. Anything else — a
 * broken database, a corrupt row — still throws, because a chat that silently opens
 * model-less on a real failure is harder to diagnose than one that fails loudly.
 */
/** The two DAL reads this needs, injectable so the unit test does not have to
 *  replace the `@/dal` barrel. `mock.module` is process-wide in bun and never
 *  undone, so a barrel stubbed down to two exports breaks every sibling test
 *  file in the same run — which is exactly what it did here. */
export type ThreadModelReads = {
  getSelectedModel: typeof getSelectedModel
  getDefaultModelForThread: typeof getDefaultModelForThread
}

export const resolveThreadModel = async (
  db: AnyDrizzleDatabase,
  threadId: string | null,
  reads: ThreadModelReads = { getSelectedModel, getDefaultModelForThread },
): Promise<Model | null> => {
  /*
   * The deployment names its own default model and `/config` carries the name. Read
   * here, not in the DAL: the DAL has no business reaching into a store, and this is
   * the one place both reads pass through.
   *
   * Both paths carry it. An existing thread keeps the model it recorded — the name
   * reaches only the DAL's fallback, which a thread hits when its own model is gone
   * (retired by the operator, or its key never reached this device). A deployment
   * changing its mind still cannot rewrite a thread that has a model of its own.
   *
   * The store is read without React (`getState`) because this is a plain async
   * function called from hydration — the same shape `src/ai/reasoning-effort.ts` uses.
   */
  const preferredId = useConfigStore.getState().config.defaults?.models?.defaultModelId

  try {
    return threadId === null
      ? await reads.getSelectedModel(db, preferredId)
      : await reads.getDefaultModelForThread(db, threadId, preferredId)
  } catch (error) {
    if (error instanceof Error && error.message === 'No system model found') {
      return null
    }
    throw error
  }
}

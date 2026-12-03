/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). Do not upstream. */

/**
 * The pages a turn's tools took in, collected as they are stored.
 *
 * ⚠ Why a channel of our own rather than reading the SDK's `steps`: what a step
 * records of a tool result is the SDK's business, and a turn is not always one run —
 * an approval, a retry or a nudge starts another, and then the run that must hand the
 * page over has no step carrying it. The collector belongs to the REQUEST, is handed to
 * the tools as a dependency, and is drained where the next step is prepared, so the
 * hand-over does not depend on anyone's bookkeeping but ours.
 *
 * One collector per request: concurrent chats each build their own, so there is no key
 * to get wrong and nothing to clean up.
 */
export type TakenPage = {
  localFileId: string
  filename: string
  mimeType: string
  /** The tool that returned it, so the hand-over can name its provenance. */
  toolName: string
}

export type PageChannel = {
  /** Record pages a tool result just stored. */
  take: (pages: readonly TakenPage[]) => void
  /** Everything taken since the last drain, emptied. */
  drain: () => TakenPage[]
}

export const createPageChannel = (): PageChannel => {
  let pending: TakenPage[] = []
  return {
    take: (pages) => {
      if (pages.length > 0) {
        pending = [...pending, ...pages]
      }
    },
    drain: () => {
      const taken = pending
      pending = []
      return taken
    },
  }
}

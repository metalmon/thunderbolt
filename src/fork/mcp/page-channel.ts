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
  /**
   * The bytes, base64, for THIS request only.
   *
   * ⚠ They live here and nowhere else: the stored tool output keeps a reference, so a
   * page is never replayed as a wall of base64 on later turns. A projection built on a
   * later request finds an empty channel and speaks the note instead — which is the
   * fork's attachment rule (current turn in full, history as text) falling out of where
   * the bytes are kept rather than from a second rule to maintain.
   */
  data: string
}

/** The pages one tool call took in, by call id — what `toModelOutput` needs to speak. */
export type PagesByCall = ReadonlyMap<string, readonly TakenPage[]>

export type PageChannel = {
  /** Record pages a tool result just stored, under the call that returned them. */
  take: (toolCallId: string, pages: readonly TakenPage[]) => void
  /** What this call took in, for the projection that speaks its result. */
  of: (toolCallId: string) => readonly TakenPage[]
  /** Everything taken since the last drain, emptied. */
  drain: () => TakenPage[]
}

export const createPageChannel = (): PageChannel => {
  let pending: TakenPage[] = []
  const byCall = new Map<string, readonly TakenPage[]>()
  return {
    take: (toolCallId, pages) => {
      if (pages.length === 0) {
        return
      }
      pending = [...pending, ...pages]
      byCall.set(toolCallId, [...(byCall.get(toolCallId) ?? []), ...pages])
    },
    of: (toolCallId) => byCall.get(toolCallId) ?? [],
    drain: () => {
      const taken = pending
      pending = []
      return taken
    },
  }
}

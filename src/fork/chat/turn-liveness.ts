/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / session turn serialization). New file — do not upstream. */

/**
 * Is the turn waiting on a tool, or has it stopped answering?
 *
 * The send queue's watchdog exists to free a session whose turn will never
 * settle. It measured the turn's whole DURATION, which is a different
 * question: a ZeroClaw agent that runs SYNCHRONOUS delegates produces nothing
 * at all while they work — no text, no updates, by design — and at two minutes
 * the watchdog aborted it. That abort sends `session/cancel`, so the agent's
 * own log read "the client interrupted" with nobody having touched anything.
 *
 * `delegate` arrives as an ACP tool call like any other and stays in a
 * non-terminal state for as long as the delegates run, so an open tool call is
 * the measurable difference between "waiting on work" and "stopped answering" —
 * and it needs nothing from the agent.
 *
 * ⚠ It does NOT catch an agent that leaves a tool call open forever. Nothing on
 * this side can; only the agent knows. That is what the Stop button is for, and
 * why the better half of the fix belongs in ZeroClaw — see the pilot ledger.
 */

/** The non-terminal tool states: the call has been made and no result is in yet. */
const openToolStates = new Set(['input-streaming', 'input-available'])

type PartLike = { type: string; state?: string }
type MessageLike = { role: string; parts?: readonly PartLike[] }

/** Whether any tool call in the last assistant message is still awaiting its result. */
export const hasOpenToolCall = (messages: readonly MessageLike[]): boolean => {
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant') {
    return false
  }
  return (last.parts ?? []).some(
    (part) => (part.type === 'dynamic-tool' || part.type.startsWith('tool-')) && openToolStates.has(part.state ?? ''),
  )
}

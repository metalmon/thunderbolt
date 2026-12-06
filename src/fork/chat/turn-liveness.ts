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

/**
 * How long a turn may produce nothing before the send queue aborts it.
 *
 * `hasOpenToolCall` only covers the span AFTER a tool call becomes visible. The
 * span before it is unguarded, and that is the one that is long here: a gateway
 * agent reasons, then runs synchronous delegates, and emits nothing in between —
 * the pilot's own measurements put a single document step at 23 s and closing an
 * editing session at another 23 s, and a local model answering over a document's
 * context spends minutes in prefill before its first token. Two minutes stacked
 * those up and aborted a turn that was working; the abort reads in the agent's
 * log as the client having interrupted, so nothing on screen says what happened.
 *
 * Ten minutes is a lock-recovery bound, not a patience setting: the queue holds
 * one turn per session, and the Stop button is the human-paced way out. A turn
 * that will never settle only ties the session up until this fires.
 */
export const turnWatchdogMs = 600_000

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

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

/**
 * A turn is alive if it MOVED since the last look, not only if it is inside an
 * open tool call at this instant.
 *
 * ⚠⚠ Measured on the pilot: eight cancellations out of thirty, every one at
 * 600.0 s exactly. The watchdog wakes once per window and asks whether a tool
 * call is open RIGHT NOW. An agent that reasons for 150–300 s per step holds
 * nothing open between calls, so whether it survives depends on where the tick
 * happens to land — and a turn that had been working the whole ten minutes is
 * cancelled. The agent's own log then reads «the client interrupted».
 *
 * Widening the window does not fix that; it only moves the same coin toss. What
 * the watchdog is actually for is a turn that will never settle, and «nothing
 * changed in ten minutes» is that question asked directly.
 *
 * Returns a stateful probe: each call compares the turn against the previous
 * call and remembers the new shape. One probe per session, called only by the
 * watchdog, so the comparison runs once per window rather than per render.
 */
export const createTurnLiveness = (): ((messages: readonly MessageLike[]) => boolean) => {
  let previous: string | null = null
  return (messages) => {
    const shape = turnShape(messages)
    const moved = previous !== null && shape !== previous
    previous = shape
    // An open tool call is still liveness on its own: a synchronous delegate can
    // run for minutes without the turn changing shape at all.
    return moved || hasOpenToolCall(messages)
  }
}

/**
 * What the turn looks like now, cheaply. Part count, each part's type and state,
 * and the length of any text — enough to notice a token arriving, a tool call
 * opening or closing, and a part being added, without copying the content.
 */
const turnShape = (messages: readonly MessageLike[]): string => {
  const last = messages.at(-1)
  if (!last || last.role !== 'assistant') {
    return `${messages.length}:none`
  }
  const parts = (last.parts ?? []).map((part) => `${part.type}/${part.state ?? ''}/${part.text?.length ?? 0}`).join('|')
  return `${messages.length}:${parts}`
}

/** The non-terminal tool states: the call has been made and no result is in yet. */
const openToolStates = new Set(['input-streaming', 'input-available'])

type PartLike = { type: string; state?: string; text?: string }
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

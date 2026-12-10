/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { irohDisabledReason } from '@/acp/iroh/iroh-transport'

/**
 * What the connection card should actually print, given the error it holds.
 *
 * ⚠⚠ This exists because promoting the server's own sentence to the visible
 * line promoted OURS with it. Thrown Errors stay English by project rule and
 * are translated at the display boundary — but there was no boundary here, so
 * «Peer-to-peer connections are turned off: this deployment declares no iroh
 * relay.» reached the operator verbatim, in the middle of a Russian panel.
 *
 * The split is the point:
 *
 * - **ours** — a message this app wrote, matched against the constant that
 *   produced it, and returned as a descriptor the render site resolves. These
 *   get to be proper copy rather than control-flow text with a millisecond
 *   count in them.
 * - **theirs** — anything else is a bridge refusing in words written for a
 *   person, and that sentence is the whole value of the exchange. Returned
 *   exactly as sent: never matched, never rewritten, never prefixed. ⚠ The
 *   bridge's five refusal reasons are deliberately indistinguishable from each
 *   other, so branching on their text would break a property somebody built on
 *   purpose.
 *
 * @param error The card's connection error, or `null`.
 * @returns A descriptor to resolve, the peer's own text, or `null` when there
 *   is nothing worth printing and the caller's generic line should stand.
 */
export const connectionErrorText = (error: Error | null): MessageDescriptor | string | null => {
  const message = error?.message?.trim()
  if (!message) {
    return null
  }
  if (message === irohDisabledReason) {
    // Deliberately the same copy the add form shows for the same condition, so
    // one msgid serves both surfaces and they cannot drift apart.
    return msg`This deployment declares no relay, so a bridge cannot be reached. Ask your administrator to set one.`
  }
  // Our own deadline, named by the word its message is built around. It carries
  // a millisecond count written for a log, not for the person reading the card.
  if (message.includes('deadline')) {
    return msg`The server did not answer in time. If approval has since been given, retry the connection.`
  }
  return message
}

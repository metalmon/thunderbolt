/* Copyright (c) Okta Plus LLC. All rights reserved.
 * Fork-owned file (see AGENTS.md: additive fork surface). */

import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { dialsBareNodeId } from './relay'

/**
 * A bare NodeId is exactly the ed25519 key as 52 lowercase base32 characters.
 * An `EndpointTicket` shares that alphabet but embeds the relay and direct
 * addresses too, so it is strictly longer — which is the whole difference that
 * matters here. `isIrohTarget` (`src/lib/iroh-target.ts`) accepts both; this
 * pattern picks out the one that cannot stand on its own.
 */
const bareNodeIdPattern = /^[a-z2-7]{52}$/

/**
 * Why a bare identifier cannot be dialled here, or `null` when it can.
 *
 * ⚠⚠ The bridge hands the operator **both** identifiers
 * (`cli/src/iroh/endpoint.ts:80`), and only one of them survives a self-hosted
 * relay. A ticket carries the relay URL inside it and dials on any transport; a
 * bare NodeId has to be looked up in n0's directory, which a deployment running
 * its own relay deliberately does not use. Left alone it does not fail cleanly —
 * it hangs until the dial times out, and a timeout reads as "the bridge is
 * down" rather than "this identifier cannot work here". So it is refused in
 * words, while the operator is still looking at the field.
 *
 * ⚠ Silent when iroh is off altogether: "off" is the answer that operator
 * needs, and the caller's own gate says it first. Two refusals for one input
 * would just bury the useful one.
 *
 * @param target What the operator typed — a URL, a ticket or a bare NodeId.
 * @param relay The resolved relay answer (see `resolveRelayUrl`).
 * @returns A descriptor the caller resolves with `i18n._`, or `null`.
 */
export const bareNodeIdRefusal = (target: string, relay: string | undefined): MessageDescriptor | null => {
  if (!bareNodeIdPattern.test(target.trim())) {
    return null
  }
  if (relay === undefined || dialsBareNodeId(relay)) {
    return null
  }
  return msg`This deployment uses its own relay, so a bare identifier cannot be looked up. Paste the connection ticket the bridge prints instead.`
}

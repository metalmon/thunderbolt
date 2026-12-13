/* Copyright (c) 2026 Okta Plus. All rights reserved.
 * Fork-owned module. Not part of the upstream MPL-2.0 work. */

/**
 * Whether a failed sign-out counts as REFUSED by the server, which is what makes
 * upstream block the sign-out and offer a retry.
 *
 * Blocking is right while the server is merely busy or cross, and a trap the moment
 * it is gone for good. In a closed perimeter that is an ordinary Tuesday: the stand
 * moves to another address, the certificate is replaced, the operator typed the host
 * wrong. The address can only be changed from the account button, reachable only
 * after signing out — so an unreachable server locks the person out of their own
 * device, with their chats on it, and nothing in the interface to turn.
 *
 * One exception, as narrow as the evidence: `fetch` rejects with a `TypeError` and
 * nothing else when it cannot reach the host at all (the spec calls it a network
 * error), and that is exactly what a dead backend produces — `TypeError: Failed to
 * fetch`, observed in the console of a client pointed at a stand that had been taken
 * down. A returned error carrying `status: 0` is the same fact in the other shape.
 * Everything else — any answered status, any other thrown error — keeps blocking,
 * because then either the server decided, or we do not know what happened, and
 * neither is ours to wave through.
 *
 * What the exception costs: the session stays valid on the server until it expires.
 * The device is wiped either way, which is what the user asked for; nothing here
 * grants access that revoking would have taken away.
 */
export const signOutWasRefused = (error: unknown): boolean => {
  if (error instanceof TypeError) {
    return false
  }
  return (error as { status?: unknown } | null | undefined)?.status !== 0
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { AuthClient } from '@/contexts/auth-context'
import { signOutWasRefused } from '@/fork/auth/sign-out-refusal'
import { rememberSignedOutHere } from '@/fork/auth/unbound-without-credentials'
import { isSsoMode } from '@/lib/auth-mode'

/**
 * Confirm sign-out on the server before clearing local data or leaving the app. Returns false when
 * the server refuses the sign-out, so callers can offer a retry. SSO goes to
 * `/signed-out`, because a reload would send the browser back through the identity provider.
 *
 * Fork: a server that cannot be reached at all is not a refusal — see `signOutWasRefused`.
 */
export const signOutAndLeave = async (authClient: AuthClient, clearLocal: () => Promise<void>): Promise<boolean> => {
  try {
    const { data, error } = await authClient.signOut({ fetchOptions: { disableSignal: true } })
    if (error) {
      console.error('Failed to sign out:', error)
    }
    if (error ? signOutWasRefused(error) : !data?.success) {
      return false
    }
  } catch (error) {
    console.error('Failed to sign out:', error)
    if (signOutWasRefused(error)) {
      return false
    }
  }

  // Fork: recorded here rather than in either caller, because both need it and the one that needs
  // it most is reached only when the server is down. It is what lets the next boot know nobody is
  // signed in on this device without asking a server that may never answer again.
  rememberSignedOutHere()

  try {
    await clearLocal()
  } catch (error) {
    console.error('Failed to clear local data:', error)
  }

  if (isSsoMode()) {
    window.location.replace('/signed-out')
  } else {
    window.location.reload()
  }
  return true
}

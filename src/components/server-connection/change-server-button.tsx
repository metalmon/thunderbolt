/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Trans } from '@lingui/react/macro'
import { Button } from '@/components/ui/button'
import { useConfigStore } from '@/api/config-store'
import { canLeaveUnreachableServer, leaveUnreachableServer } from '@/fork/local-mode/leave-unreachable-server'
import { canChangeServer, disconnectUnclaimedServer } from '@/lib/server-connection'
import { useLocalSettingsStore } from '@/stores/local-settings-store'

/** Correct a server choice before its first account sign-in without deleting local work. */
export const ChangeServerButton = () => {
  useLocalSettingsStore((state) => state.cloudUrl)
  useLocalSettingsStore((state) => state.serverHasAuthenticated)
  // Fork: subscribed, not read once — the config fetch settles after the first render, and
  // whether the server answered is half of what decides this button.
  useConfigStore((state) => state.configReachable)
  // Fork: two ways out, and the second is why this button exists for someone whose server is
  // gone. Upstream's own case is "the server was never used"; ours is "the server cannot be
  // reached", which upstream's predicate refuses forever once an account has signed in.
  const canCorrect = canChangeServer()
  if (!canCorrect && !canLeaveUnreachableServer()) {
    return null
  }
  return (
    <Button
      variant="outline"
      onClick={() => {
        if (!canCorrect) {
          void leaveUnreachableServer()
          return
        }
        disconnectUnclaimedServer()
        // Unload pending auth requests and queries before choosing another server.
        window.location.reload()
      }}
    >
      <Trans>Change server</Trans>
    </Button>
  )
}

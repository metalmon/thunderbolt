/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { getAppVersion } from './app-version'

/** The name Thunderbolt introduces itself with to every protocol peer (ACP agents, MCP servers).
 *  Fork: `volt` goes out over the wire and lands in somebody else's allowlist — voltd's
 *  `interactive_clients` names it — so this is wire identity, not a visible string. */
const clientName = 'volt'

/** Reported when nothing injected `VITE_APP_VERSION`. Vite always does (build and dev server), so in
 *  practice only code run outside Vite, such as `bun test`, reaches this. */
const unversionedBuild = '0.0.0-dev'

/**
 * The `clientInfo` Thunderbolt sends in the ACP and MCP `initialize` handshakes: the product name and the
 * running build's version. Unlike `X-App-Version`, this is protocol-level identification meant for the peer,
 * so it is correct to send to external servers.
 */
export const getClientInfo = (): { name: string; version: string } => ({
  name: clientName,
  version: getAppVersion() ?? unversionedBuild,
})

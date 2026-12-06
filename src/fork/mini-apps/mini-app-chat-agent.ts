/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / mini apps). New file — do not upstream. */

import { builtInAgent } from '@/defaults/agents'
import type { Agent } from '@/types/acp'

/**
 * The agent a chat opened beside a mini app runs on.
 *
 * A mini app's tools reach the BUILT-IN agent only: the host declares them to
 * the in-browser Pi loop as MCP tools, while a remote ACP agent is handed
 * `mcpServers: []` and never learns the app exists. A mini-app chat on a
 * gateway agent therefore answers "there is no such tool" to everything the
 * panel offers — which reads as the app being broken rather than as the wrong
 * agent being selected.
 *
 * So a chat that belongs to an app pins the built-in agent, on open as well as
 * on reopen: the pin is a property of the surface, not a choice the user made
 * once. `undefined` hands the decision back to `resolveSessionAgent` — that
 * covers a chat with no app (every other chat) and a deployment that disabled
 * the built-in agent, where the ordinary chain still opens a usable chat.
 */
export const agentForMiniAppChat = (agents: readonly Agent[], miniAppId: string | null): Agent | undefined =>
  miniAppId === null ? undefined : agents.find((agent) => agent.id === builtInAgent.id)

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / mini apps). New file — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { builtInAgent } from '@/defaults/agents'
import type { Agent } from '@/types/acp'
import { agentForMiniAppChat } from './mini-app-chat-agent'

const gateway: Agent = { ...builtInAgent, id: 'gost', name: 'ZeroClaw' }

describe('agentForMiniAppChat', () => {
  it('leaves a chat with no app to the ordinary chain', () => {
    expect(agentForMiniAppChat([gateway, builtInAgent], null)).toBeUndefined()
  })

  it("pins a mini app's chat to the built-in agent", () => {
    expect(agentForMiniAppChat([gateway, builtInAgent], 'office')?.id).toBe(builtInAgent.id)
  })

  it('leaves the chain alone where the deployment has no built-in agent', () => {
    expect(agentForMiniAppChat([gateway], 'office')).toBeUndefined()
  })
})

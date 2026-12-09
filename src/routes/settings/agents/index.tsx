/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useConfigCapability } from '@/hooks/use-config-capability'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'

import { testAcpConnection } from '@/acp'
import { selectAllowCustomAgents } from '@/api/config-store'
import { useChatStore } from '@/chats/chat-store'
import { DetailPanelSurface } from '@/components/detail-panel'
import { AgentDetail } from '@/components/settings/agents/agent-detail'
import { AgentList } from '@/components/settings/agents/agent-list'
import { CreateAgentDetailPanel } from '@/components/settings/agents/create-agent-detail-panel'
import { ThunderboltCliDetail, ThunderboltCliRow } from '@/components/settings/agents/thunderbolt-cli'
import { isCliAgentEnabled } from '@/fork/cli-agent/cli-agent-enabled'
import { SettingsListBody, settingsListBodyRowsClass, SettingsListPane } from '@/components/settings/settings-list'
import { PageCreateAction } from '@/components/ui/page-create-action'
import { PageHeader } from '@/components/ui/page-header'
import { useDatabase } from '@/contexts'
import { deleteAgent, updateAgent, useAllAgents } from '@/dal'
import { useCurrentAgentOwner, useCurrentOwnerIsAnonymous } from '@/fork/agents/agent-owner'
import { useEntityActionIntent } from '@/search/actions/use-entity-action-intent'

type AgentsSettingsPageProps = {
  /** Test/DI override for reading this app's iroh NodeId. Forwarded to the add
   *  form's pairing panel and used by the transparent same-account enrollment.
   *  Production omits and lazy-loads the wasm client. */
  loadAppNodeId?: () => Promise<string>
  /** Test/DI override for app NodeId self-enrollment, fired when an iroh agent is added.
   *  Production omits and binds the authenticated client. */
  enrollIroh?: () => Promise<void>
}

/**
 * Settings page listing every agent the user can chat with: the built-in
 * Thunderbolt assistant, system-provided agents synced from `/agents`
 * discovery, and user-added custom remote ACP endpoints. Rows are read-only —
 * clicking one slides in a detail panel (same slide-in idiom as the skills
 * page) where all viewing and management happens. The only other affordance
 * is "+" → the Add Custom Agent panel.
 */
const AgentsSettingsPage = ({ loadAppNodeId, enrollIroh }: AgentsSettingsPageProps = {}) => {
  const { t } = useLingui()
  const db = useDatabase()
  const agents = useAllAgents()
  // Fork: the owner comes from the owner seam, not from the session directly. Two
  // answers to "who am I" is what left autonomous mode unable to add an agent: the
  // seam named the device, this gate asked a session that mode never has. One source
  // makes "who we show" and "who we allow" impossible to diverge.
  const currentUserId = useCurrentAgentOwner()
  const allowCustomAgents = useConfigCapability(selectAllowCustomAgents)
  // Fork: anonymous accounts are local-only (the backend rejects their sync) and churn
  // user.id, so custom-agent ownership by id is meaningless — the detail panel relaxes
  // its management gate for them. See `@/fork/agents/manage-anonymous-agent`.
  //
  // Read from the owner store, not from the session: the owner seam is published from
  // one place, and deriving this from a local instead is what made the line depend on a
  // binding another patch branch owns — a conflict on every rebuild. Anchored below
  // `allowCustomAgents` for the same reason: that line nobody else edits.
  const isAnonymous = useCurrentOwnerIsAnonymous()

  // The add form, the CLI install card, and the agent rows all share the one
  // slide-in panel slot, so the selection is a single union — the panels are
  // mutually exclusive by construction (a string sentinel could collide with
  // a server-chosen agent id).
  const [activePanel, setActivePanel] = useState<
    { kind: 'add' } | { kind: 'agent'; id: string; action?: 'edit' | 'remove' } | { kind: 'cli' } | null
  >(null)
  const cliOpen = activePanel?.kind === 'cli'
  const addOpen = activePanel?.kind === 'add'

  // Deriving from the live list means the panel follows sync: if the active
  // agent is deleted on another device, `activeAgent` turns undefined and the
  // panel closes on its own.
  const activeAgent = activePanel?.kind === 'agent' ? agents.find((a) => a.id === activePanel.id) : undefined
  const panelOpen = addOpen || activeAgent !== undefined || cliOpen

  const closePanel = () => setActivePanel(null)
  const openAddPanel = () => setActivePanel({ kind: 'add' })
  const openAgentPanel = (id: string) => setActivePanel({ kind: 'agent', id })
  const toggleAgentPanel = (id: string) =>
    setActivePanel((current) => (current?.kind === 'agent' && current.id === id ? null : { kind: 'agent', id }))
  const toggleCliPanel = () => setActivePanel((current) => (current?.kind === 'cli' ? null : { kind: 'cli' }))

  // Palette (Cmd+K) create/edit intents arrive as one-shot router state and
  // route into the page's existing handlers (THU-768). "Edit" opens the
  // agent's detail panel — the same read-only-or-editable surface a row click
  // opens — so built-in/system agents (and ids no longer present) degrade to a
  // read-only view or no-op rather than forcing an edit. Context-menu removal
  // opens the same ownership-gated confirmation as the detail panel.
  useEntityActionIntent('agent', {
    onCreate: openAddPanel,
    onEdit: openAgentPanel,
  })

  const renderPanel = () => {
    if (addOpen) {
      return <CreateAgentDetailPanel onClose={closePanel} loadAppNodeId={loadAppNodeId} enrollIroh={enrollIroh} />
    }
    if (activeAgent) {
      return (
        <AgentDetail
          // Keyed by id so inline-edit drafts reset when switching agents.
          key={`${activeAgent.id}:${activePanel?.kind === 'agent' ? activePanel.action : ''}`}
          initialAction={activePanel?.kind === 'agent' ? activePanel.action : undefined}
          agent={activeAgent}
          currentUserId={currentUserId}
          isAnonymous={isAnonymous}
          onClose={closePanel}
          onRemoved={closePanel}
          onUpdate={async (patch) => {
            const wireIdentityChanged = await updateAgent(db, activeAgent.id, patch, currentUserId)
            if (wireIdentityChanged) {
              // Refresh any live chat sessions pointed at this agent so their next
              // send reconnects against the new endpoint (THU-695).
              useChatStore.getState().applyAgentWireIdentityChange({ ...activeAgent, ...patch })
            }
          }}
          onDelete={async () => {
            await deleteAgent(db, activeAgent.id, currentUserId)
          }}
          testAcpConnection={testAcpConnection}
        />
      )
    }
    if (cliOpen) {
      return <ThunderboltCliDetail onClose={closePanel} />
    }
    return null
  }

  return (
    <div className="relative flex h-full">
      <div className="min-w-0 flex-1 overflow-hidden">
        {/* The pane's md:min-w keeps the rows readable when the detail panel
            is open on a narrow window: the list stops shrinking and slides
            under the panel (the column's overflow-hidden clips it at the
            panel edge). */}
        <SettingsListPane className="gap-6">
          <PageHeader title={t`Agents`}>
            {allowCustomAgents && <PageCreateAction label={t`New Agent`} onClick={openAddPanel} />}
          </PageHeader>

          {/* Clicking the already-open row closes the panel — the rows carry
              aria-pressed, so they behave as the toggles they announce.
              The CLI row shares the list's row gap so it reads as one list
              (gap-4, matching the models page). */}
          <SettingsListBody className={settingsListBodyRowsClass}>
            <AgentList
              agents={agents}
              currentUserId={currentUserId}
              onEditAgent={(id) => setActivePanel({ kind: 'agent', id, action: 'edit' })}
              onRemoveAgent={(id) => setActivePanel({ kind: 'agent', id, action: 'remove' })}
              selectedId={activeAgent?.id ?? null}
              onOpenAgent={(agent) => toggleAgentPanel(agent.id)}
            />

            {/* Fork: the row is the ONLY thing that opens the CLI panel
                (`toggleCliPanel` has no other caller), so one gate here hides
                the feature whole. */}
            {isCliAgentEnabled() && <ThunderboltCliRow isSelected={cliOpen} onOpen={toggleCliPanel} />}
          </SettingsListBody>
        </SettingsListPane>
      </div>

      <DetailPanelSurface open={panelOpen} onClose={closePanel}>
        {renderPanel()}
      </DetailPanelSurface>
    </div>
  )
}

export default AgentsSettingsPage

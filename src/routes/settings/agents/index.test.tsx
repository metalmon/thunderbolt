/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { AuthClient } from '@/contexts'
import { useConfigStore } from '@/api/config-store'
import { createAgent, getAllAgents } from '@/dal'
import { setCurrentAgentOwner } from '@/fork/agents/agent-owner'
import { resetTestDatabase, setupTestDatabase, teardownTestDatabase } from '@/dal/test-utils'
import { getDb } from '@/db/database'
import { createMockAuthClient } from '@/test-utils/auth-client'
import { waitForElement } from '@/test-utils/powersync-reactivity-test'
import { createTestProvider } from '@/test-utils/test-provider'
import { useLocalSettingsStore } from '@/stores/local-settings-store'
import { getClock } from '@/testing-library'
import '@testing-library/jest-dom'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import AgentsSettingsPage from './index'
import { getAppName } from '@/lib/branding-selectors'
import { seedDeclaredRelay } from '@/fork/iroh/test-relay'

const anonSession = {
  user: { id: 'anon-1', email: '', name: '', isAnonymous: true },
}

const authedSession = {
  user: { id: 'user-1', email: 'a@b.com', name: 'Alice', isAnonymous: false },
}

type PageProps = Parameters<typeof AgentsSettingsPage>[0]

const renderPage = (authClient: AuthClient, props: PageProps = {}) => {
  const TestProvider = createTestProvider({ authClient })
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <TestProvider>
      <MemoryRouter initialEntries={['/settings/agents']}>{children}</MemoryRouter>
    </TestProvider>
  )
  return render(<AgentsSettingsPage {...props} />, { wrapper: Wrapper })
}

// The page is available to everyone: the built-in agent is local-first and
// custom ACP agents (including iroh targets, which bypass the proxy entirely)
// work without a real account, so there is no auth-based gating.
/* Fork: these tests dial a peer, so they stand in for a deployment that
   declares a relay — without one, iroh is off and the dial refuses.
   ⚠ The PUBLIC network specifically: their target is a bare NodeId, which only
   n0's directory can resolve. A self-hosted relay would refuse it, and that
   refusal is pinned by `validate-agent-url.test.ts` and `dialable.test.ts` —
   these suites are about the pairing panel and the Add gating instead. */
seedDeclaredRelay('n0')

describe('AgentsSettingsPage — availability', () => {
  beforeAll(async () => {
    await setupTestDatabase()
  })

  afterAll(async () => {
    await teardownTestDatabase()
  })

  beforeEach(async () => {
    await resetTestDatabase()
    localStorage.clear()
    // Fork: the page lists the current owner's agents; app.tsx sets this from the session.
    setCurrentAgentOwner(authedSession.user.id)
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
  })

  it('renders for anonymous users', () => {
    const authClient = createMockAuthClient({ session: anonSession })
    renderPage(authClient)

    expect(screen.getByRole('heading', { name: 'Agents' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /new agent/i })).toBeInTheDocument()
  })

  it('renders for authenticated users', () => {
    const authClient = createMockAuthClient({ session: authedSession })
    renderPage(authClient)

    expect(screen.getByRole('heading', { name: 'Agents' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /new agent/i })).toBeInTheDocument()
  })

  it('enables New Agent without a cloud session', () => {
    renderPage(createMockAuthClient())

    const add = screen.getByRole('button', { name: /new agent/i })
    expect(add).toBeEnabled()
    fireEvent.click(add)
    expect(screen.getByRole('heading', { name: 'Add Agent' })).toBeInTheDocument()
  })

  it('still hides New Agent when the connected deployment forbids custom agents', () => {
    const previousConfig = useConfigStore.getState().config
    const previousSettings = useLocalSettingsStore.getState()
    useLocalSettingsStore.setState({ cloudUrl: 'https://enterprise.example/v1', localMode: false })
    useConfigStore.setState({ config: { ...previousConfig, allowCustomAgents: false } })
    try {
      renderPage(createMockAuthClient({ session: authedSession }))
      expect(screen.queryByRole('button', { name: /new agent/i })).not.toBeInTheDocument()
    } finally {
      useConfigStore.setState({ config: previousConfig })
      useLocalSettingsStore.setState(previousSettings)
    }
  })

  it('opens the detail panel when a row is clicked and closes it again', () => {
    const authClient = createMockAuthClient({ session: authedSession })
    renderPage(authClient)

    // Nothing selected — the built-in detail heading only exists in the panel.
    expect(screen.queryByRole('button', { name: 'Close details' })).not.toBeInTheDocument()

    // ⚠ Read, not hardcoded. `builtInAgent.name` is a getter over `getAppName()`,
    // which the fork resolves from the deployment's BRANDING rather than baking a
    // name in — so an unbranded test config yields the upstream default. Pinning
    // either spelling makes this test a hostage of a branding decision it does
    // not test.
    const appName = getAppName()

    fireEvent.click(screen.getByRole('button', { name: `Open ${appName}` }))

    expect(screen.getByRole('heading', { name: appName })).toBeInTheDocument()
    // The detail copy was reworded ("always here, no setup needed") and names the
    // brand from the catalogs, so match the one fragment that is neither: "built
    // into the app" alone also matches the row's provenance line behind the panel.
    // The button and heading above carry the DEPLOYMENT's name, read above, which
    // is not a catalog message, so the harness reads it as shipped.
    expect(screen.getByText(/no setup needed/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Close details' }))
    expect(screen.queryByRole('button', { name: 'Close details' })).not.toBeInTheDocument()
  })

  /*
   * Fork: the terminal-agent row is hidden by a build switch until the binary is
   * useful on an ordinary office machine — on Windows its shell tool needs a real
   * `bash.exe` and throws without one, and a model has to be reachable. Hidden,
   * not removed, so both positions of the switch are what these pin.
   */
  describe('the terminal-agent row', () => {
    const env = import.meta.env as Record<string, string | undefined>

    afterEach(() => {
      delete env.VITE_CLI_AGENT_ENABLED
    })

    it('is offered by a build that says nothing', () => {
      delete env.VITE_CLI_AGENT_ENABLED
      renderPage(createMockAuthClient({ session: authedSession }))

      expect(screen.getByRole('button', { name: /Open .* CLI/ })).toBeInTheDocument()
    })

    it('is gone from a build that opted out', () => {
      env.VITE_CLI_AGENT_ENABLED = 'false'
      renderPage(createMockAuthClient({ session: authedSession }))

      // The page itself still renders — only the row is missing.
      expect(screen.getByRole('heading', { name: 'Agents' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Open .* CLI/ })).toBeNull()
    })
  })
})

describe('AgentsSettingsPage — transparent same-account enrollment', () => {
  const irohTarget = 'a'.repeat(52)
  const appNodeId = 'b'.repeat(52)

  beforeAll(async () => {
    await setupTestDatabase()
  })

  afterAll(async () => {
    await teardownTestDatabase()
  })

  beforeEach(async () => {
    await resetTestDatabase()
    localStorage.clear()
    // Fork: the page lists the current owner's agents; app.tsx sets this from the session.
    setCurrentAgentOwner(authedSession.user.id)
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
  })

  /** Opens the New Agent form and enters a valid iroh target. */
  const openAddIrohAgent = (enrollIroh: () => Promise<void>) => {
    const authClient = createMockAuthClient({ session: authedSession })
    renderPage(authClient, { loadAppNodeId: async () => appNodeId, enrollIroh })
    fireEvent.click(screen.getByRole('button', { name: /new agent/i }))
    fireEvent.change(screen.getByPlaceholderText('My Agent'), { target: { value: 'Laptop Bridge' } })
    fireEvent.change(screen.getByPlaceholderText(/paste an iroh ticket/i), { target: { value: irohTarget } })
  }

  it('self-enrolls this app exactly once when adding an iroh agent', async () => {
    const enrollIroh = mock(async () => {})
    openAddIrohAgent(enrollIroh)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Agent' }))
      await getClock().runAllAsync()
    })

    expect(enrollIroh).toHaveBeenCalledTimes(1)
    expect(enrollIroh).toHaveBeenCalledWith()
    expect((await getAllAgents(getDb(), authedSession.user.id)).some((agent) => agent.url === irohTarget)).toBe(true)
  })

  it('still creates the agent when enrollment fails', async () => {
    const enrollIroh = mock(async () => {
      throw new Error('no account (standalone)')
    })
    openAddIrohAgent(enrollIroh)
    expect(screen.getByTestId('iroh-pairing-panel')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Agent' }))
      await getClock().runAllAsync()
    })

    expect((await getAllAgents(getDb(), authedSession.user.id)).some((agent) => agent.url === irohTarget)).toBe(true)
  })

  it('does not block the add on a never-resolving enrollment', async () => {
    const enrollIroh = mock(() => new Promise<void>(() => {}))
    openAddIrohAgent(enrollIroh)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Agent' }))
      await getClock().runAllAsync()
    })

    expect((await getAllAgents(getDb(), authedSession.user.id)).some((agent) => agent.url === irohTarget)).toBe(true)
    expect(screen.queryByPlaceholderText(/paste an iroh ticket/i)).not.toBeInTheDocument()
  })

  it('opens the existing removal confirmation from a custom agent context menu', async () => {
    await createAgent(getDb(), {
      id: 'menu-agent',
      name: 'Menu agent',
      type: 'remote-acp',
      transport: 'websocket',
      url: 'wss://agent.example/acp',
      description: null,
      enabled: 1,
      userId: authedSession.user.id,
    })
    renderPage(createMockAuthClient({ session: authedSession }))
    fireEvent.contextMenu(await waitForElement(() => screen.queryByRole('button', { name: 'Open Menu agent' })))
    fireEvent.click(await waitForElement(() => screen.queryByRole('menuitem', { name: 'Remove' })))
    expect(await waitForElement(() => screen.queryByRole('alertdialog'))).toHaveTextContent('Delete Menu agent?')
    expect((await getAllAgents(getDb(), authedSession.user.id)).some((agent) => agent.id === 'menu-agent')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect((await getAllAgents(getDb(), authedSession.user.id)).some((agent) => agent.id === 'menu-agent')).toBe(true)
  })

  it('does not enroll when editing an iroh agent', async () => {
    const db = getDb()
    const enrollIroh = mock(async () => {})
    await createAgent(db, {
      id: 'existing-iroh-agent',
      name: 'Existing Bridge',
      type: 'remote-acp',
      transport: 'iroh',
      url: irohTarget,
      description: null,
      enabled: 1,
      userId: authedSession.user.id,
    })
    const authClient = createMockAuthClient({ session: authedSession })
    renderPage(authClient, { loadAppNodeId: async () => appNodeId, enrollIroh })

    const openButton = await waitForElement(() => screen.queryByRole('button', { name: 'Open Existing Bridge' }))
    fireEvent.click(openButton)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed Bridge' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      await getClock().runAllAsync()
    })

    expect(enrollIroh).not.toHaveBeenCalled()
    expect(
      (await getAllAgents(db, authedSession.user.id)).find((agent) => agent.id === 'existing-iroh-agent')?.name,
    ).toBe('Renamed Bridge')
  })
})

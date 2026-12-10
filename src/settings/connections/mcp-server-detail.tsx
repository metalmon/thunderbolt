/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import { Check, Copy, LockKeyhole, RefreshCw } from 'lucide-react'

import { DetailDivider, DetailPanel, DetailSectionTitle } from '@/components/detail-panel'
import { AvailableTools } from '@/components/available-tools'
import { DetailActionsMenu, DetailEditDeleteMenuItems } from '@/components/settings/detail-actions-menu'
import { StatusIndicator, type StatusState } from '@/components/status-indicator'
import { connectionErrorText } from '@/fork/mcp/connection-error-text'
import { Button, mutedIconButtonClass } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import type { OAuthCardState } from '@/hooks/use-mcp-server-oauth'
import type { McpServer } from '@/types'
import { cleanServerUrl, serverDisplayName } from './display'
import { getMemoryMcpProvider } from '@/memory/providers'
import { MemoryConnectionStatus } from '@/settings/memory-connections/memory-connection-status'
import { MemoryProviderLogo } from '@/components/memory-provider-logo'

const statusLabels: Record<string, MessageDescriptor> = {
  connected: msg`Connected`,
  connecting: msg`Connecting…`,
  disconnected: msg`Disconnected`,
  error: msg`Connection error`,
  // Fork: the server is reachable and has given us nothing yet — on a bridge
  // that means a person has not pressed Allow. ⚠ This map is not exhaustive by
  // type, so a missing key costs no compile error and shows an empty label.
  'awaiting-approval': msg`Waiting for approval on the bridge`,
  'no-answer': msg`No answer from the server`,
}

const disabledStatusLabel = msg`Disabled`

// Protocol names, not copy — `iroh (peer-to-peer)` carries one translatable
// word, but splitting a protocol identifier for it isn't worth the churn.
const transportLabels: Record<string, string> = {
  http: 'HTTP',
  sse: 'SSE',
  iroh: 'iroh (peer-to-peer)',
  stdio: 'stdio',
}

/**
 * Slide-in detail panel for one MCP server: live status with the retry /
 * authorize affordances, the endpoint, and the connected server's tool list.
 * Edit and Delete live in the ⋯ menu (same idiom as skills/agents).
 */
export const McpServerDetail = ({
  server,
  status,
  connectionError,
  actionError,
  oauthState,
  tools,
  isRetrying,
  onRetry,
  onAuthorize,
  onCancelAuthorize,
  onEnable,
  onEdit,
  onDelete,
  onClose,
}: {
  server: McpServer
  status: StatusState
  /** A genuine connection failure (enabled, not connected, non-OAuth). */
  connectionError: Error | null
  /** A failed user action on this server (e.g. a retry that threw). */
  actionError: string | null
  oauthState: OAuthCardState | { phase: 'authorized' } | null
  tools: string[]
  isRetrying: boolean
  onRetry: () => void
  onAuthorize: () => void
  onCancelAuthorize?: () => void
  onEnable?: () => void
  onEdit: () => void
  onDelete: () => void
  onClose: () => void
}) => {
  const { i18n, t } = useLingui()
  const { copy, isCopied } = useCopyToClipboard()
  const transportLabel = transportLabels[server.type ?? 'http'] ?? server.type
  const memoryProvider = getMemoryMcpProvider(server.url)

  const handleCopyUrl = async () => {
    try {
      await copy(server.url ?? '')
    } catch (error) {
      console.error('Failed to copy URL:', error)
    }
  }

  const isEnabled = server.enabled === 1
  const isAuthorizing = oauthState?.phase === 'authorizing'
  const showAuthorize = oauthState?.phase === 'needs-auth' || oauthState?.phase === 'error'
  const isAuthorized = oauthState?.phase === 'authorized'
  // Fork: our own states carry a reason of their own and must survive the
  // generic 'error' — the tool-list failure is fed through `connectionError`
  // so the message and the Retry button appear, but "waiting for a person" and
  // "nobody answered" are not the same thing as "connection error".
  const effectiveStatus: StatusState = !isEnabled
    ? 'neutral'
    : status === 'awaiting-approval' || status === 'no-answer'
      ? status
      : connectionError
        ? 'error'
        : status

  const errorText = connectionErrorText(connectionError ?? null)

  const actionsMenu = (
    <DetailActionsMenu>
      <DetailEditDeleteMenuItems onEdit={onEdit} onDelete={onDelete} />
    </DetailActionsMenu>
  )

  return (
    <DetailPanel
      title={serverDisplayName(server)}
      icon={memoryProvider && <MemoryProviderLogo provider={memoryProvider.id} />}
      subtitle={memoryProvider ? undefined : cleanServerUrl(server.url ?? '')}
      actions={actionsMenu}
      onClose={onClose}
    >
      {memoryProvider ? (
        <MemoryConnectionStatus
          provider={memoryProvider}
          enabled={isEnabled}
          status={status}
          oauthState={oauthState}
          connectionError={connectionError}
          actionError={actionError}
          isRetrying={isRetrying}
          onRetry={onRetry}
          onAuthorize={onAuthorize}
          onCancelAuthorize={onCancelAuthorize}
          onEnable={onEnable}
        />
      ) : (
        <>
          <div className="flex shrink-0 flex-col gap-2">
            <DetailSectionTitle>
              <Trans>Status</Trans>
            </DetailSectionTitle>
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-2 text-base text-foreground">
                <StatusIndicator status={effectiveStatus} size="sm" />
                {i18n._(effectiveStatus === 'neutral' ? disabledStatusLabel : statusLabels[effectiveStatus])}
              </span>
              <span className="flex items-center gap-2">
                {connectionError && (
                  <Button variant="outline" size="sm" disabled={isRetrying} onClick={onRetry}>
                    <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isRetrying ? 'animate-spin' : ''}`} />
                    {isRetrying ? <Trans>Retrying…</Trans> : <Trans>Retry connection</Trans>}
                  </Button>
                )}
                {(showAuthorize || isAuthorizing) && (
                  <Button variant="outline" size="sm" disabled={isAuthorizing} onClick={onAuthorize}>
                    <LockKeyhole className="h-3.5 w-3.5 mr-1.5" />
                    {isAuthorizing ? <Trans>Authorizing…</Trans> : <Trans>Authorize</Trans>}
                  </Button>
                )}
                {isAuthorized && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="sm" onClick={onAuthorize}>
                        <Check className="h-3.5 w-3.5 mr-1.5 text-success" />
                        <Trans>Re-authorize</Trans>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      <p>
                        <Trans>Authorized. Re-run the OAuth flow if access was revoked.</Trans>
                      </p>
                    </TooltipContent>
                  </Tooltip>
                )}
              </span>
            </div>
            {connectionError && (
              /* Fork: the server's own sentence is the visible one. A bridge
                 answers a refusal in words written for a person ("the database
                 is not published yet — publish it first"), and upstream hid
                 that in a tooltip behind "check the URL", which sends the
                 operator looking in the wrong place. The generic line stays as
                 the fallback for errors that carry no readable message.
                 ⚠ `connectionErrorText` is what keeps OUR OWN thrown Errors out
                 of that line: they stay English by project rule, so each is
                 translated here instead of being printed as control-flow text. */
              <Tooltip>
                <TooltipTrigger asChild>
                  <p className="text-sm text-destructive cursor-default">
                    {errorText === null ? (
                      <Trans>Could not connect to this server. Check the URL and that the server is reachable.</Trans>
                    ) : typeof errorText === 'string' ? (
                      errorText
                    ) : (
                      i18n._(errorText)
                    )}
                  </p>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p className="max-w-xs break-words">
                    <Trans>Could not connect to this server. Check the URL and that the server is reachable.</Trans>
                  </p>
                </TooltipContent>
              </Tooltip>
            )}
            {actionError && <p className="text-sm text-destructive">{actionError}</p>}
            {oauthState?.phase === 'needs-auth' && (
              <p className="text-sm text-muted-foreground">
                {oauthState.message ?? t`This server requires authorization. Click Authorize to connect.`}
              </p>
            )}
            {oauthState?.phase === 'error' && <p className="text-sm text-destructive">{oauthState.message}</p>}
          </div>

          <DetailDivider />

          <div className="flex shrink-0 flex-col gap-2">
            <DetailSectionTitle>
              {server.type === 'iroh' ? <Trans>Bridge target</Trans> : <Trans>Server URL</Trans>}
            </DetailSectionTitle>
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 break-all font-mono text-sm text-foreground">{server.url}</p>
              <Button
                variant="ghost"
                size="icon"
                aria-label={server.type === 'iroh' ? t`Copy bridge target` : t`Copy URL`}
                className={mutedIconButtonClass}
                onClick={handleCopyUrl}
                disabled={isCopied}
              >
                {isCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>
            <p className="text-[length:var(--font-size-xs)] text-muted-foreground">
              <Trans>Transport: {transportLabel}</Trans>
            </p>
          </div>
        </>
      )}

      {isEnabled && tools.length > 0 && (
        <>
          <DetailDivider />
          <AvailableTools tools={tools.map((tool) => ({ name: tool, enabled: true }))} />
        </>
      )}
    </DetailPanel>
  )
}

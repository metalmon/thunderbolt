/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { ChevronDown, Folder } from 'lucide-react'
import { useState } from 'react'

import { DetailActionsMenu } from '@/components/settings/detail-actions-menu'
import { DetailPanel, DetailSectionTitle } from '@/components/detail-panel'
import { IconTile } from '@/components/settings/icon-tile'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useFormatters } from '@/i18n/use-formatters'
import type { FolderView } from '../folders-store'

/**
 * One folder's card. Three lines and one action, deliberately: everything here
 * is a fact the pass already produced, so nothing on it has to be kept fresh by
 * hand and there is no "re-index" button — indexing is automatic.
 */
export const FolderCard = ({
  folder,
  onRemove,
  onClose,
}: {
  folder: FolderView
  onRemove: () => void
  onClose: () => void
}) => {
  const { t } = useLingui()
  const formatters = useFormatters()
  const [showUnreadable, setShowUnreadable] = useState(false)

  return (
    <DetailPanel
      title={folder.name}
      subtitle={folder.path}
      icon={
        <IconTile>
          <Folder className="size-5" aria-hidden="true" />
        </IconTile>
      }
      onClose={onClose}
      actions={
        <DetailActionsMenu label={t`Folder actions`}>
          <DropdownMenuItem variant="destructive" onSelect={onRemove}>
            <Trans>Remove from search</Trans>
          </DropdownMenuItem>
        </DetailActionsMenu>
      }
    >
      <dl className="flex flex-col gap-3 text-[length:var(--font-size-sm)]">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-muted-foreground">
            <Trans>Documents</Trans>
          </dt>
          {/* No count until a pass has finished: a zero would read as "nothing found here". */}
          <dd>
            {folder.documents === null ? (
              <span className="text-muted-foreground">
                <Trans>counting…</Trans>
              </span>
            ) : (
              formatters.compactNumber(folder.documents)
            )}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-muted-foreground">
            <Trans>Updated</Trans>
          </dt>
          <dd>
            {folder.updatedAt === null ? (
              <span className="text-muted-foreground">
                <Trans>not yet</Trans>
              </span>
            ) : (
              formatters.relativeTime(new Date(folder.updatedAt))
            )}
          </dd>
        </div>
        {folder.unreadable.length > 0 && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="flex items-center gap-1 self-start text-muted-foreground hover:text-foreground"
              aria-expanded={showUnreadable}
              onClick={() => setShowUnreadable((shown) => !shown)}
            >
              <Plural
                value={folder.unreadable.length}
                one="Could not be read — # file"
                other="Could not be read — # files"
              />
              <ChevronDown
                className={showUnreadable ? 'size-4 rotate-180 transition-transform' : 'size-4 transition-transform'}
                aria-hidden="true"
              />
            </button>
            {showUnreadable && (
              <ul className="flex flex-col gap-1 text-[length:var(--font-size-xs)] text-muted-foreground">
                {folder.unreadable.map((file) => (
                  <li key={file.path} className="truncate">
                    {file.path} — {file.why}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </dl>
      <DetailSectionTitle>
        <Trans>Folder</Trans>
      </DetailSectionTitle>
      <Button variant="outline" className="self-start" onClick={() => void revealItemInDir(folder.path)}>
        <Trans>Open folder</Trans>
      </Button>
    </DetailPanel>
  )
}

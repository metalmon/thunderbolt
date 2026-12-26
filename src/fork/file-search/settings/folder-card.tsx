/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { ChevronDown, Folder } from 'lucide-react'
import { useState } from 'react'

import { DetailActionsMenu } from '@/components/settings/detail-actions-menu'
import { DetailField } from '@/components/settings/detail-field'
import { DetailPanel } from '@/components/detail-panel'
import { IconTile } from '@/components/settings/icon-tile'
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
  onRename,
  onRemove,
  onClose,
}: {
  folder: FolderView
  onRename: () => void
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
        <DetailActionsMenu>
          <DropdownMenuItem onSelect={onRename}>
            <Trans>Rename</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void revealItemInDir(folder.path)}>
            <Trans>Open folder</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onRemove}>
            <Trans>Remove from search</Trans>
          </DropdownMenuItem>
        </DetailActionsMenu>
      }
    >
      {/* `DetailField` is the app's own labeled-value block for a detail panel —
          the same one the model detail uses — rather than a hand-rolled list with
          its own type scale. */}
      <div className="flex flex-col gap-4">
        <DetailField label={t`Documents`}>
          {/* ⚠ A folder that is off is not searched, so it has no number — but saying
              only that read as "its documents are gone from here", which is false until
              a pass reaches them. The switch silences retrieval at once; the text stays
              beside the installation meanwhile, and inside a closed perimeter that
              difference is the whole question. So the card says both.
              No count until a pass has finished, either: a zero would read as "nothing
              found here" rather than "not counted yet". */}
          {!folder.enabled ? (
            <div className="flex flex-col gap-1">
              <p className="text-base text-muted-foreground">
                <Trans>Not searched</Trans>
              </p>
              {folder.stillIndexed !== null && (
                <p className="text-[length:var(--font-size-sm)] text-muted-foreground">
                  <Plural
                    value={folder.stillIndexed}
                    one="# document still in the index"
                    other="# documents still in the index"
                  />
                </p>
              )}
            </div>
          ) : folder.unreachable !== null ? (
            /* ⚠⚠ Ahead of the count on purpose: an unreachable folder holds nothing,
               so "0" is not a small number — it is the wrong answer to the question
               the field asks. The native side says a root it cannot open yields zero
               files and no error, which is why this used to read as an empty folder.
               The reason comes from the operating system and is shown as it arrives:
               "access denied" and "the network is unreachable" ask for different
               things from the person, and only one of them is about Volt. */
            <div className="flex flex-col gap-1">
              <p className="text-base text-destructive">
                <Trans>Folder is unavailable</Trans>
              </p>
              <p className="text-[length:var(--font-size-sm)] text-muted-foreground">{folder.unreachable}</p>
            </div>
          ) : folder.documents === null ? (
            <p className="text-base text-muted-foreground">
              <Trans>counting…</Trans>
            </p>
          ) : (
            <p className="text-base text-foreground">{formatters.compactNumber(folder.documents)}</p>
          )}
        </DetailField>
        <DetailField label={t`Updated`}>
          {folder.updatedAt === null ? (
            <p className="text-base text-muted-foreground">
              <Trans>never</Trans>
            </p>
          ) : (
            <p className="text-base text-foreground">{formatters.relativeTime(new Date(folder.updatedAt))}</p>
          )}
        </DetailField>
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
      </div>
    </DetailPanel>
  )
}

/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Trans, useLingui } from '@lingui/react/macro'
import { open } from '@tauri-apps/plugin-dialog'
import { Folder } from 'lucide-react'
import { useState } from 'react'

import { DetailPanel } from '@/components/detail-panel'
import { IconTile } from '@/components/settings/icon-tile'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/**
 * Adding a folder, and renaming one. Two fields, like every other thing this
 * app creates in a detail panel — the OS picker fills the path rather than
 * standing in for the whole step, so the name is the user's to write and is
 * visible before anything is added.
 *
 * The name is display only: the folder's LABEL prefixes every `путь#номер` the
 * model prints, so it is set once from the directory and never moves.
 */
export const FolderForm = ({
  mode,
  initialName = '',
  initialPath = '',
  busy,
  refusal,
  onSubmit,
  onClose,
}: {
  mode: 'create' | 'rename'
  initialName?: string
  initialPath?: string
  busy?: boolean
  refusal?: string | null
  onSubmit: (values: { name: string; path: string }) => void
  onClose: () => void
}) => {
  const { t } = useLingui()
  const [name, setName] = useState(initialName)
  const [path, setPath] = useState(initialPath)
  const creating = mode === 'create'

  const browse = async () => {
    const picked = await open({ directory: true, multiple: false })
    if (typeof picked !== 'string') {
      return
    }
    setPath(picked)
    // The directory's own name is the obvious first answer; the user can rewrite it.
    if (!name.trim()) {
      setName(picked.split(/[\\/]/).filter(Boolean).pop() ?? '')
    }
  }

  return (
    <DetailPanel
      title={creating ? t`Add folder` : t`Rename folder`}
      icon={
        <IconTile>
          <Folder className="size-5" aria-hidden="true" />
        </IconTile>
      }
      onClose={onClose}
    >
      <form
        className="flex flex-1 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit({ name: name.trim(), path: path.trim() })
        }}
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="folder-name">
            <Trans>Name</Trans>
          </Label>
          <Input
            id="folder-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t`Contracts`}
            required
            disabled={busy}
            autoComplete="off"
            autoFocus={!creating}
          />
        </div>
        {creating && (
          <div className="flex flex-col gap-2">
            <Label htmlFor="folder-path">
              <Trans>Path</Trans>
            </Label>
            <div className="flex gap-2">
              <Input
                id="folder-path"
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder={t`Choose a folder on this computer`}
                required
                disabled={busy}
                autoComplete="off"
              />
              <Button type="button" variant="outline" disabled={busy} onClick={() => void browse()}>
                <Trans>Choose…</Trans>
              </Button>
            </div>
          </div>
        )}
        {refusal && <p className="text-[length:var(--font-size-sm)] text-destructive">{refusal}</p>}
        <Button type="submit" className="self-start" disabled={busy || !name.trim() || (creating && !path.trim())}>
          {creating ? <Trans>Add</Trans> : <Trans>Save</Trans>}
        </Button>
      </form>
    </DetailPanel>
  )
}

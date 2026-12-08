/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Trans, useLingui } from '@lingui/react/macro'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen } from 'lucide-react'
import { useState } from 'react'

import { DetailPanel } from '@/components/detail-panel'
import { Button } from '@/components/ui/button'
import { BackButton } from '@/components/ui/back-button'
import { FormFooter } from '@/components/ui/form-footer'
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

  /*
   * The dialog is raised in Rust (`file_search_pick_folder`), not here: the fork's
   * native invariant is that the webview never chooses a native path, so
   * `dialog:allow-open` is not granted to it. See
   * `src/fork/tauri/native-invariants.test.ts`.
   */
  const browse = async () => {
    const picked = await invoke<string | null>('file_search_pick_folder')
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
    <DetailPanel title={creating ? t`Add folder` : t`Rename folder`} onClose={onClose}>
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
            <div className="flex w-full items-center gap-2">
              <Input
                id="folder-path"
                className="flex-1"
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder={t`Choose a folder on this computer`}
                required
                disabled={busy}
                autoComplete="off"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="shrink-0"
                aria-label={t`Choose a folder`}
                disabled={busy}
                onClick={() => void browse()}
              >
                <FolderOpen />
              </Button>
            </div>
          </div>
        )}
        {refusal && <p className="text-[length:var(--font-size-sm)] text-destructive">{refusal}</p>}
        {/* The app's own shape for a form reached from a list: a round back arrow
            on the left, the action on the right. `mcp-server-form.tsx`,
            `memory-provider-form.tsx` and `connection-setup-footer.tsx` all do
            this; a "Cancel" button belongs to a form that has nowhere to go back
            to, which this one does not. */}
        <FormFooter className="items-center justify-between self-stretch">
          <BackButton onClick={onClose} disabled={busy} />
          <Button type="submit" isLoading={busy} disabled={busy || !name.trim() || (creating && !path.trim())}>
            {creating ? <Trans>Add</Trans> : <Trans>Save</Trans>}
          </Button>
        </FormFooter>
      </form>
    </DetailPanel>
  )
}

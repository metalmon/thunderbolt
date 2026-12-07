/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { open } from '@tauri-apps/plugin-dialog'
import { useState } from 'react'

import type { FolderView } from '../folders-store'
import { useFileSearchFolders } from '../folders-store'

/**
 * State for the file-search settings section: the folders, the one pass over
 * them, which row's card is open, and the refusal the native side gave.
 */
export const useFileSearchSettingsState = () => {
  const { folders, status, available, failure, add, remove, setEnabled } = useFileSearchFolders()
  const [openLabel, setOpenLabel] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const selected: FolderView | null = folders.find((folder) => folder.label === openLabel) ?? null

  /** Opens the OS folder picker and adds what it returns. */
  const choose = async () => {
    setRefusal(null)
    const picked = await open({ directory: true, multiple: false })
    if (typeof picked !== 'string') {
      return
    }
    try {
      await add(picked)
    } catch (error) {
      // The one refusal the user can actually hit: a folder that contains, or
      // sits inside, one already added. The native message names the other one.
      setRefusal(error instanceof Error ? error.message : String(error))
    }
  }

  return {
    folders,
    status,
    available,
    // The refusal the user just caused, or the one the native side last gave.
    refusal: refusal ?? failure,
    selected,
    choose,
    openCard: setOpenLabel,
    closeCard: () => setOpenLabel(null),
    remove: async (label: string) => {
      setOpenLabel(null)
      await remove(label)
    },
    setEnabled,
  }
}

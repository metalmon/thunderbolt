/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useState } from 'react'

import type { FolderView } from '../folders-store'
import { useFileSearchFolders } from '../folders-store'

/**
 * State for the file-search settings section: the folders, the one pass over
 * them, which row's card is open, and the refusal the native side gave.
 */
export const useFileSearchSettingsState = () => {
  const { folders, status, available, failure, loaded, add, remove, rename, setEnabled } = useFileSearchFolders()
  const [openLabel, setOpenLabel] = useState<string | null>(null)
  // Which panel is open: a card, the create form, or the rename form.
  const [form, setForm] = useState<'create' | 'rename' | null>(null)
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const selected: FolderView | null = folders.find((folder) => folder.label === openLabel) ?? null

  /** Add the folder the form describes. The refusal the native side gives — a
   *  folder that contains, or sits inside, one already added — is shown in the
   *  form rather than thrown away. */
  const submitCreate = async ({ name, path }: { name: string; path: string }) => {
    setRefusal(null)
    setBusy(true)
    try {
      await add(path, name)
      setForm(null)
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const submitRename = async ({ name }: { name: string }) => {
    if (!openLabel) {
      return
    }
    setRefusal(null)
    setBusy(true)
    try {
      await rename(openLabel, name)
      setForm(null)
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return {
    folders,
    status,
    available,
    loaded,
    // ⚠ Два разных отказа, и у каждого своё место. Одно значение на двоих
    // рисовалось СРАЗУ И В ФОРМЕ, И НА СТРАНИЦЕ за ней — наблюдение
    // заказчика 23.12.2026.
    /** Что ответила нативная сторона на действие в форме. Только форме. */
    refusal,
    /** Отказ, не связанный с формой (чтение списка, проход). Только странице. */
    failure,
    selected,
    form,
    busy,
    openCreate: () => {
      setRefusal(null)
      setOpenLabel(null)
      setForm('create')
    },
    openRename: () => setForm('rename'),
    closeForm: () => setForm(null),
    submitCreate,
    submitRename,
    openCard: setOpenLabel,
    closeCard: () => setOpenLabel(null),
    remove: async (label: string) => {
      setOpenLabel(null)
      await remove(label)
    },
    setEnabled,
  }
}

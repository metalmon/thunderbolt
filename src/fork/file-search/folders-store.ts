/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { invoke } from '@tauri-apps/api/core'
import { useEffect } from 'react'
import { create } from 'zustand'

/** One folder as the native side describes it (`FolderView` in Rust). */
export type FolderView = {
  /** Stable key, and the prefix of every document reference from this folder. */
  label: string
  /** The line the card shows large. */
  name: string
  path: string
  enabled: boolean
  /** null until the first pass over the folders has finished. */
  documents: number | null
  unreadable: { path: string; why: string }[]
}

/** One indexing pass. It covers every folder at once, so there is one of these. */
export type IndexingStatus = {
  running: boolean
  done: number
  total: number
}

const idle: IndexingStatus = { running: false, done: 0, total: 0 }

type FileSearchFoldersState = {
  folders: FolderView[]
  status: IndexingStatus
  /** Read both the list and the pass from the native side. */
  reload: () => Promise<void>
  add: (path: string) => Promise<void>
  remove: (label: string) => Promise<void>
  setEnabled: (label: string, enabled: boolean) => Promise<void>
}

/**
 * The folders the user named for file search. The native side owns them — this
 * store is a read-through cache of its answers, so every change goes there and
 * the list is read back rather than patched in place: indexing changes the row
 * (its document count, its unreadable files) as much as the user does.
 */
export const useFileSearchFoldersStore = create<FileSearchFoldersState>((set, get) => ({
  folders: [],
  status: idle,
  reload: async () => {
    try {
      const [folders, status] = await Promise.all([
        readFileSearchFolders(),
        invoke<IndexingStatus>('file_search_status'),
      ])
      set({ folders, status })
    } catch {
      set({ folders: [], status: idle })
    }
  },
  add: async (path) => {
    await invoke('file_search_add', { path })
    await get().reload()
  },
  remove: async (label) => {
    await invoke('file_search_remove', { label })
    await get().reload()
  },
  setEnabled: async (label, enabled) => {
    await invoke('file_search_set_enabled', { label, enabled })
    await get().reload()
  },
}))

/**
 * The folders as the native side has them. Read straight from there rather than
 * from the store, because the agent's toolset is assembled on every send — the
 * user may never have opened the settings page this session. Absent on a
 * platform built without the feature: an empty list is the honest answer.
 */
export const readFileSearchFolders = async (): Promise<FolderView[]> => {
  try {
    return await invoke<FolderView[]>('file_search_folders')
  } catch {
    return []
  }
}

/** True when at least one folder can answer a search right now. */
export const hasSearchableFolder = (folders: FolderView[]): boolean => folders.some((folder) => folder.enabled)

/** How often the settings page asks about a pass that is running. */
const passPollMs = 700

/**
 * The folders and the one progress line, for the settings section. Reads once on
 * mount and then follows a running pass — the native side indexes in the
 * background, so the row's document count arrives after the row does.
 */
export const useFileSearchFolders = () => {
  const store = useFileSearchFoldersStore()
  const running = store.status.running

  useEffect(() => {
    void useFileSearchFoldersStore.getState().reload()
  }, [])

  useEffect(() => {
    if (!running) {
      return
    }
    const timer = setInterval(() => void useFileSearchFoldersStore.getState().reload(), passPollMs)
    return () => clearInterval(timer)
  }, [running])

  return store
}

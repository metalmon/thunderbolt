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
  /** null until the first pass over the folders has finished, and for a disabled folder. */
  documents: number | null
  /**
   * For a DISABLED folder: how many of its documents the index still holds.
   *
   * Switching a folder off silences retrieval at once, but the extracted text stays
   * beside the installation until a pass drops it. Saying only "not searched" read as
   * "it is gone from here", which is not true yet. null for an enabled folder, and once
   * the index no longer holds anything of it.
   */
  stillIndexed: number | null
  /** When the last pass finished, in milliseconds; null before the first one. */
  updatedAt: number | null
  unreadable: { path: string; why: string }[]
  /**
   * Why the folder itself could not be opened, or null when it opens.
   *
   * ⚠ Not the same question as `unreadable`, which names files the pass reached and
   * could not read. A folder that cannot be opened at all holds NOTHING in the index,
   * and the native side cannot learn this from the walk: a root it cannot open yields
   * zero files and no error, so a first pass over a dead share looks exactly like a
   * pass over an empty one — which is what the card used to show.
   */
  unreachable: string | null
}

/**
 * One indexing pass. It covers every folder at once, so there is one of these —
 * and that is why the rail lives in the section header rather than on a card: the
 * native side reports progress for the PASS, with no split per folder.
 *
 * ⚠ This comment used to end "it carries no count: the native pass reports no
 * progress". That stopped being true when the sink crossed the process boundary,
 * and the field right below it has said otherwise ever since. Kept as a note
 * because the stale half outlived the change by three days in plain sight.
 */
export type IndexingStatus = {
  running: boolean
  /**
   * How far the running pass has got, when it says so at all.
   *
   * ⚠ null while `running` is NOT "nothing is happening" — it is "there is no
   * measurement yet". The native side walks every directory before it takes the
   * index lock and reports nothing until it has, which on a network share is
   * minutes. The rail draws that as a dotted line, never as an empty header.
   *
   * `total` null means the phase has no honest denominator: either none exists,
   * or showing one as a fraction would lie — the walk's own 10-of-10 is 100 %,
   * and the extraction that follows starts again at 1 %.
   */
  progress: { done: number; total: number | null } | null
  /**
   * Папки, из-за которых НЕ СОСТОЯЛАСЬ пересборка индекса, именами. Пусто — не
   * отказывали.
   *
   * ⚠⚠ Не то же, что `unreachable` у папки, хотя причина общая: там про ОДНУ папку,
   * здесь про весь индекс. Пересборка начинается с пустого манифеста, поэтому
   * glossa отказывается её делать, пока хоть один корень не открывается, — и индекс
   * остаётся на отставшей схеме целиком.
   */
  blockedBy: string[]
}

const idle: IndexingStatus = { running: false, progress: null, blockedBy: [] }

type FileSearchFoldersState = {
  folders: FolderView[]
  status: IndexingStatus
  /**
   * Whether the native side answered. False on a build without the feature —
   * which the section explains, rather than showing an empty list as if the
   * user simply had not added a folder yet.
   */
  available: boolean
  /**
   * The last refusal the native side gave, when it was a real error rather than
   * an absent command. Kept apart from `available` so a one-off failure on a
   * desktop machine is not reported as "this build has no file search".
   */
  failure: string | null
  /**
   * Ответил ли рабочий хоть раз. До этого список пуст ПОТОМУ ЧТО НЕ СПРАШИВАЛИ, а не
   * потому что папок нет.
   *
   * ⚠⚠ Без этого страница объявляла вывод раньше, чем узнавала факт: список приходит
   * межпроцессным вызовом, а отрисовка идёт сразу, и первые миллисекунды человек
   * видел «Папок пока нет» — при том, что папки у него есть. Заказчик это и заметил:
   * «моргнул экран недоступности». Ноль папок и «ещё не спрашивали» — разные вещи,
   * и различие теперь несёт поле, а не догадка читающего.
   *
   * ⚠ Ставится ОДИН раз и больше не снимается. Снимать на каждую перезагрузку значило
   * бы гасить список при каждом возврате в раздел — то же мигание, только наоборот.
   */
  loaded: boolean
  /** Read both the list and the pass from the native side. */
  reload: () => Promise<void>
  add: (path: string, name?: string) => Promise<void>
  /** The card's name only. The label, which every reference carries, stays. */
  rename: (label: string, name: string) => Promise<void>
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
  available: true,
  failure: null,
  loaded: false,
  reload: async () => {
    try {
      const [folders, status] = await Promise.all([
        invoke<FolderView[]>('file_search_folders'),
        invoke<IndexingStatus>('file_search_status'),
      ])
      set({ folders, status, available: true, failure: null, loaded: true })
    } catch (error) {
      // Tauri answers an unregistered command with "...not found". Anything
      // else is a build that HAS file search and a call that went wrong, and
      // saying "desktop only" there would be a lie about the cause.
      const message = error instanceof Error ? error.message : String(error)
      const absent = /not found|not allowed|unknown command/i.test(message)
      // ⚠ `loaded` и здесь: отказ — тоже ответ. Иначе страница молчала бы вечно про
      // сборку без этих команд, вместо того чтобы сказать «только на компьютере».
      set({ folders: [], status: idle, available: !absent, failure: absent ? null : message, loaded: true })
    }
  },
  add: async (path, name) => {
    // The name goes in WITH the folder, not as a rename after it. It becomes the
    // label — the prefix of every document key — and glossa fixes a label at
    // creation: changing one later rewrites every key and breaks the grounding
    // built under the old form (its configuration.md, "Corpus roots and document
    // keys"). Added first and renamed second, the corpus was indexed under the
    // directory's own name and the person's name stayed a caption.
    await invoke<FolderView>('file_search_add', { path, name: name?.trim() || null })
    await get().reload()
  },
  rename: async (label, name) => {
    await invoke('file_search_rename', { label, name })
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
 * Как часто страница переспрашивает, когда НАШ проход не идёт.
 *
 * ⚠⚠ Раньше в покое она не спрашивала вовсе, и это стало неверным, когда проходы
 * забрала служба glossa в рабочем процессе: её работу признак `running` не поднимает,
 * потому что он про наш проход. Человек правил файл, вотчер срабатывал за секунды,
 * индекс переписывался — а раздел, открытый у него на экране, не менялся НИКОГДА.
 * Нашёл заказчик, уже после того как починили саму карточку: «переустановил, изменил
 * файл и нихрена не изменилось».
 *
 * ⚠ Пять секунд, а не 700 мс: в покое это два дешёвых чтения — список папок и штамп
 * манифеста, который к тому же закеширован по времени файла. Частить тут незачем,
 * а молчать нельзя.
 */
const idlePollMs = 5000

/**
 * The folders and the one progress line, for the settings section. Reads on mount and
 * keeps asking while the section is open: the index is kept current by a service in
 * ANOTHER process, so nothing in this one marks the moment its work lands.
 */
export const useFileSearchFolders = () => {
  const store = useFileSearchFoldersStore()
  const running = store.status.running

  useEffect(() => {
    void useFileSearchFoldersStore.getState().reload()
  }, [])

  // ⚠ Опрос идёт ВСЕГДА, пока раздел открыт, — меняется только частота. Условие
  // «только когда идёт наш проход» описывало мир, где проходы вело окно.
  useEffect(() => {
    const every = running ? passPollMs : idlePollMs
    const timer = setInterval(() => void useFileSearchFoldersStore.getState().reload(), every)
    return () => clearInterval(timer)
  }, [running])

  return store
}

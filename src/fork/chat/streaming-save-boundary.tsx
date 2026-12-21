/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). New file — do not upstream. */

import type { PropsWithChildren } from 'react'

import type { SaveStreamingMessageFunction } from '@/types'

type StreamingSaveBoundaryProps = PropsWithChildren<{
  /** Kept in the signature so restoring the upstream handler is one line. */
  saveStreamingMessage: SaveStreamingMessageFunction
}>

/**
 * Where upstream persists a partial assistant message every 500 ms while it
 * streams. The fork does not.
 *
 * ⚠⚠ Why, measured on a customer machine: those saves exist ONLY for crash
 * recovery — upstream says so itself, and the authoritative save runs in the chat
 * instance's `onFinish` regardless. But each one writes the message IN FULL, and
 * PowerSync records every write as a complete copy of the row in its upload queue.
 * The message grows, so each copy is larger than the last, and the cost of one
 * message goes as the SQUARE of how long it streams.
 *
 * What that came to: 35 442 queue entries for 1038 messages — 34 per message —
 * and 1.28 GB of queue in five days. One ten-minute answer cost 101 MB on its own.
 * The database reached 1.5 GB and the application hung opening it. None of it could
 * ever leave the device: the queue only drains while sync is connected, and this
 * deployment runs signed in with sync off.
 *
 * ⚠ The trade the owner took, in their words: if a crash loses one turn, so be it.
 * It is a narrower loss than it sounds — `onFinish` saves on every terminal path
 * including abort and error, so only the process dying mid-stream loses anything.
 *
 * The prop is still accepted so that putting upstream's handler back is a one-line
 * change, and so the hook that produces it does not become dead code.
 */
export const StreamingSaveBoundary = ({ children }: StreamingSaveBoundaryProps) => <>{children}</>

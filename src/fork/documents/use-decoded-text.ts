/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon). New file — do not upstream. */

import { useEffect, useState } from 'react'

import { decodeDocumentText } from './decode-text'

export type DecodedTextState =
  | { status: 'loading' }
  | { status: 'ready'; text: string }
  | { status: 'error'; message: string }

/**
 * Read a blob's bytes and decode them with {@link decodeDocumentText}.
 *
 * A legitimate effect: an async read on mount with cleanup, not derived state. The
 * decode cannot happen during render because the bytes arrive from a promise, and it
 * must not happen via `blob.text()` — that is UTF-8 unconditionally, which is the very
 * bug this fork's decoder exists to avoid.
 */
export const useDecodedText = (blob: Blob, declaredType?: string): DecodedTextState => {
  const [state, setState] = useState<DecodedTextState>({ status: 'loading' })
  useEffect(() => {
    let cancelled = false
    blob
      .arrayBuffer()
      .then((bytes) => {
        if (!cancelled) {
          setState({ status: 'ready', text: decodeDocumentText(bytes, declaredType ?? blob.type) })
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ status: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      })
    return () => {
      cancelled = true
    }
  }, [blob, declaredType])
  return state
}

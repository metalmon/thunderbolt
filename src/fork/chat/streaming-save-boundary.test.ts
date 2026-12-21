/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt). New file — do not upstream. */

/**
 * The fork does not persist partial assistant messages while they stream.
 *
 * ⚠⚠ This is a source invariant because the failure it guards is a SYNC, not a
 * code change: upstream owns `detail.tsx`, and a rebase that restores its own
 * handler there would put the behaviour back with nothing failing. The cost is
 * not theoretical — it was measured at 1.28 GB of upload queue in five days, 34
 * writes per message, 101 MB for a single ten-minute answer, and an application
 * that hung opening its own database.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Resolved against this file: the `src/` leg runs as `bun test --cwd=src`, so a
// repo-root-relative path reads `<repo>/src/src/...` and throws at import.
const detail = readFileSync(resolve(import.meta.dirname, '../../chats/detail.tsx'), 'utf8')

describe('a streaming message is not persisted on every tick', () => {
  it('mounts the fork boundary, not upstream’s partial-save handler', () => {
    expect(detail).toContain("import { StreamingSaveBoundary } from '@/fork/chat/streaming-save-boundary'")
    expect(detail).toContain('<StreamingSaveBoundary')
  })

  it('does not mount SavePartialAssistantMessagesHandler anywhere in the tree', () => {
    // A sync can restore the import, the element, or both; either one brings the
    // behaviour back, so neither may appear.
    expect(detail).not.toContain('SavePartialAssistantMessagesHandler')
  })

  it('still hands the boundary the save function, so restoring upstream is one line', () => {
    // Not decoration: without the prop the hook that produces it becomes dead code,
    // and putting the handler back would be a wider change than reverting one line.
    expect(detail).toContain('saveStreamingMessage={saveStreamingMessage}')
  })
})

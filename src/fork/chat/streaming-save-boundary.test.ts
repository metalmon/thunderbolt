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

  it('still hands the boundary the save function — it saves once, so it needs it', () => {
    expect(detail).toContain('saveStreamingMessage={saveStreamingMessage}')
  })

  it('saves exactly once per message, not on a throttle', () => {
    // ⚠⚠ The reason this cannot be "save nothing": with no assistant row at all a
    // crashed thread ends with a USER message, and `useChatAutomation` auto-runs a
    // thread in exactly that shape — so the turn would be REPLAYED on reopening,
    // tool calls and deliveries included. Their guards against that are saved
    // markers (`stoppedByUser`) and a crash sets none. Losing a turn was agreed;
    // performing it twice was not.
    const boundary = readFileSync(resolve(import.meta.dirname, 'streaming-save-boundary.tsx'), 'utf8')
    expect(boundary).toContain('saved.current.has(latest.id)')
    expect(boundary).toContain('saved.current.add(latest.id)')
    expect(boundary).not.toContain('useThrottledCallback')
    expect(boundary).not.toContain('streamingSaveThrottleMs')
  })

  it('names the automation it protects, so the reason survives a rewrite', () => {
    const boundary = readFileSync(resolve(import.meta.dirname, 'streaming-save-boundary.tsx'), 'utf8')
    expect(boundary).toContain('useChatAutomation')
  })
})

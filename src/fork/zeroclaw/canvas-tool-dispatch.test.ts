/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/* Fork-owned (metalmon / Volt live-test). See ./FORK.md — do not upstream. */

import { describe, expect, it } from 'bun:test'
import { z } from 'zod'

import type { ToolConfig } from '@/types'
import { answerCanvasToolCall, dispatchCanvasTool } from './canvas-tool-dispatch'
import { canvasJsonRpcErrors } from './canvas-errors'

const tool = (name: string, execute: ToolConfig['execute']): ToolConfig => ({
  name,
  description: 'd',
  verb: 'v',
  parameters: z.object({ q: z.string() }),
  execute,
})

const deps = (tools: ToolConfig[]) => ({ loadTools: async () => tools })

describe('dispatchCanvasTool', () => {
  it('runs the named tool and hands its output back', async () => {
    const tools = [tool('search', async ({ q }: { q: string }) => `нашёл ${q}`)]

    const result = await dispatchCanvasTool({ name: 'search', args: { q: 'смета' } }, deps(tools))

    expect(result).toEqual({ ok: true, output: 'нашёл смета' })
  })

  // The lookup IS the boundary: a page can only reach what this build and these
  // settings actually offer. Naming anything else answers, rather than hangs.
  it('refuses a name this build does not have', async () => {
    const result = await dispatchCanvasTool({ name: 'rm_rf', args: {} }, deps([tool('search', async () => 'x')]))

    expect(result).toEqual({
      ok: false,
      code: canvasJsonRpcErrors.NO_SUCH_TOOL.code,
      message: expect.stringContaining('rm_rf'),
    })
  })

  // The page is untrusted input. The schema is what says so.
  it('refuses arguments the tool schema rejects', async () => {
    const result = await dispatchCanvasTool(
      { name: 'search', args: { q: 42 } },
      deps([tool('search', async () => 'unreachable')]),
    )

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe(canvasJsonRpcErrors.BAD_ARGUMENTS.code)
    }
  })

  it('turns a throwing tool into an answer, not a hang', async () => {
    const tools = [
      tool('search', async () => {
        throw new Error('индекс не открылся')
      }),
    ]

    const result = await dispatchCanvasTool({ name: 'search', args: { q: 'смета' } }, deps(tools))

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe(canvasJsonRpcErrors.TOOL_FAILED.code)
      expect(result.message).toContain('индекс не открылся')
    }
  })

  it('passes the parsed arguments, not the raw ones', async () => {
    let seen: unknown = null
    const tools = [
      tool('search', async (params: unknown) => {
        seen = params
        return 'ok'
      }),
    ]

    await dispatchCanvasTool({ name: 'search', args: { q: 'смета', лишнее: 1 } }, deps(tools))

    expect(seen).toEqual({ q: 'смета' })
  })
})

describe('answerCanvasToolCall', () => {
  const build = {
    result: (id: string | number, output: unknown) => ({ kind: 'result', id, output }),
    error: (id: string | number, code: number, message: string) => ({ kind: 'error', id, code, message }),
  }

  it('posts the output back into the frame it came from', async () => {
    const posted: unknown[] = []
    const tools = [tool('search', async ({ q }: { q: string }) => `нашёл ${q}`)]

    await answerCanvasToolCall({ name: 'search', args: { q: 'смета' }, jsonRpcId: 7 }, deps(tools), (m) => posted.push(m), build)

    expect(posted).toEqual([{ kind: 'result', id: 7, output: 'нашёл смета' }])
  })

  // A request carrying an id must never go unanswered — the controller says so about
  // its own paths, and a dispatched call is no exception.
  it('posts an error rather than nothing when the tool refuses', async () => {
    const posted: unknown[] = []

    await answerCanvasToolCall({ name: 'absent', args: {}, jsonRpcId: 'x' }, deps([]), (m) => posted.push(m), build)

    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ kind: 'error', id: 'x', code: canvasJsonRpcErrors.NO_SUCH_TOOL.code })
  })
})
